"""A fake Firefox for black-box tests of the context-tree binary.

It starts the binary in host mode, speaks the native messaging side of protocol 3 as api/README.md describes it,
and plays a small Context Tree extension: pairing, scopes, contexts, search and action batches with approval.
Every reply it sends is checked against api/v3.schema.json, so the fake cannot drift from the schema.

Point CONTEXT_TREE_BIN at a build; by default the tests use native-rs/target/release/context-tree.
"""

import contextlib
import hashlib
import json
import os
import secrets
import select
import socket
import struct
import subprocess
import tempfile
import threading
import time
import unittest
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

REPO = Path(__file__).resolve().parent.parent
BIN = Path(os.environ.get("CONTEXT_TREE_BIN", REPO / "native-rs/target/release/context-tree"))
SCHEMA = json.loads((REPO / "api/v3.schema.json").read_text())
EXTENSION = "context-tree@pimlock.github.io"
CHROME_ORIGIN = "chrome-extension://dlnnjcldaipfcbliieliajbkgbbkhfpb/"
MESSAGES = json.loads((REPO / "extension/_locales/en/messages.json").read_text())
# The switch that connects the host, as Settings labels it and its page.
CONNECT_SWITCH = (
    f"“{MESSAGES['toolsConnect']['message']}” in Context Tree Settings → {MESSAGES['optionsTools']['message']}"
)
# The same switch, for a browser in another language. tests/test_host_commands.js checks it against the page.
CONNECT_PLACE = "If Settings is in another language, the switch is the first one on its sixth page."
FRAME = struct.Struct("=I")
WAIT = 10
NOW_MS = 1_765_800_000_000
JSONObject = dict[str, Any]


def require_binary(case: unittest.TestCase) -> None:
    if not BIN.is_file():
        case.skipTest(f"{BIN} is not built; run scripts/test.sh rust")


def validator(ref: str) -> Draft202012Validator:
    return Draft202012Validator({"$ref": ref, "$defs": SCHEMA["$defs"]})


def check(ref: str, value: object) -> None:
    errors = [f"{list(error.absolute_path)}: {error.message}" for error in validator(ref).iter_errors(value)]
    if errors:
        raise AssertionError(f"{value!r} does not match {ref}: {errors}")


def method_schema(method: str, part: str) -> str:
    return str(SCHEMA["methods"][method][part]["$ref"])


def frame(payload: bytes) -> bytes:
    return FRAME.pack(len(payload)) + payload


@contextlib.contextmanager
def private_root() -> Iterator[Path]:
    # AF_UNIX paths are limited to about 104 bytes on macOS, so keep the directory short.
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="ctc-") as directory:
        root = Path(directory)
        root.chmod(0o700)
        (root / "home").mkdir()
        yield root


def bridge_env(root: Path, **extra: str) -> dict[str, str]:
    env = {
        **os.environ,
        # The binary names itself by its full path unless this shell would find it as `context-tree`.
        "PATH": f"{BIN.resolve().parent}{os.pathsep}{os.environ.get('PATH', os.defpath)}",
        "CONTEXT_TREE_SOCKET": str(root / "api.sock"),
        "HOME": str(root / "home"),
        "CONTEXT_TREE_NO_ACTIVATE": "1",
    }
    # Chrome's and Chromium's folders follow the last two, which would lead out of the temporary home.
    for name in ("CONTEXT_TREE_TIMEOUT_MS", "CHROME_CONFIG_HOME", "XDG_CONFIG_HOME"):
        env.pop(name, None)
    return {**env, **extra}


def read_exact(stream: Any, size: int, wait: float = WAIT) -> bytes:
    data = b""
    deadline = time.monotonic() + wait
    while len(data) < size:
        ready, _, _ = select.select([stream], [], [], max(0, deadline - time.monotonic()))
        if not ready:
            raise TimeoutError(f"no data from the host after {wait}s")
        chunk = os.read(stream.fileno(), size - len(data))
        if not chunk:
            break
        data += chunk
    return data


def error(code: str, message: str, retryable: bool = False, **details: Any) -> JSONObject:
    value: JSONObject = {"code": code, "message": message, "retryable": retryable}
    if details:
        value["details"] = details
    return value


class ApiFailure(Exception):
    def __init__(self, code: str, message: str, **details: Any) -> None:
        super().__init__(message)
        self.error = error(code, message, **details)


def initial_contexts() -> list[JSONObject]:
    return [
        {
            "id": "c9",
            "name": "PR reviews",
            "state": "open",
            "tabs": [
                {
                    "id": "t1",
                    "parentId": None,
                    "title": "Fix login",
                    "url": "https://example.com/pull/12",
                    "active": True,
                    "openedAt": NOW_MS - 2 * 86_400_000,
                    "lastUsedAt": NOW_MS - 3_600_000,
                },
                {
                    "id": "t2",
                    "parentId": "t1",
                    "title": "Diff",
                    "url": "https://example.com/pull/12/files",
                    "note": "check the login tests",
                    "openedAt": None,
                    "lastUsedAt": None,
                },
            ],
        },
        {"id": "c3", "name": "Admin", "state": "open", "tabs": []},
        {
            "id": "c2",
            "name": "Trip",
            "state": "parked",
            "tabs": [{"id": "t5", "parentId": None, "title": "Flights", "url": "https://travel.example/flights"}],
        },
    ]


class Action:
    def __init__(self, action_id: str, client: JSONObject, params: JSONObject) -> None:
        self.id = action_id
        self.client = client
        self.params = params
        self.state = "pending"
        self.code = f"{secrets.token_hex(2)}-{secrets.token_hex(2)}"
        self.done = threading.Event()
        self.result: JSONObject = {}
        self.tickets: set[str] = set()


class FakeFirefox:
    """The extension's side of the native port: a running host process and its stdio."""

    def __init__(self, root: Path, *args: str, env: dict[str, str] | None = None, binary: Path = BIN) -> None:
        self.root = root
        self.process = subprocess.Popen(
            # As Firefox starts it, unless the test says otherwise.
            [str(binary), *(args or (str(root / "context_tree.json"), EXTENSION))],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env or bridge_env(root),
        )
        # Whether Firefox has the user's permission to share tabs with tools. Older extensions never say.
        self.data_allowed = True
        self.write_lock = threading.Lock()
        self.lock = threading.Lock()
        self.requests: list[JSONObject] = []
        self.cancels: list[str] = []
        self.progress_sent: list[JSONObject] = []
        self.request_seen = threading.Condition(self.lock)
        self.contexts = initial_contexts()
        self.clients: dict[str, JSONObject] = {}
        self.actions: dict[str, Action] = {}
        self.auto_approve = False
        self.reply_delay = 0.0
        self.handler: Callable[[str, JSONObject], None] | None = None
        self.thread: threading.Thread | None = None

    # Native messaging.

    def send(self, value: object) -> None:
        self.send_raw(frame(json.dumps(value).encode()))

    def send_raw(self, data: bytes) -> None:
        assert self.process.stdin
        with self.write_lock:
            self.process.stdin.write(data)
            self.process.stdin.flush()

    def receive(self, wait: float = WAIT) -> Any:
        assert self.process.stdout
        header = read_exact(self.process.stdout, FRAME.size, wait)
        if not header:
            return None
        (length,) = FRAME.unpack(header)
        return json.loads(read_exact(self.process.stdout, length))

    def hello(self) -> JSONObject:
        message = self.receive()
        assert isinstance(message, dict), message
        return message

    def connect(self) -> None:
        hello = self.hello()
        assert hello["type"] == "hello" and hello["protocols"] == [3], hello
        self.send({"type": "accept", "protocol": 3, "extensionVersion": "1.4.0"})
        ready = self.receive()
        assert ready == {"type": "ready", "protocol": 3}, ready
        self.serve()

    def serve(self) -> None:
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()

    def loop(self) -> None:
        while True:
            try:
                message = self.receive(wait=3600)
            except (TimeoutError, OSError, ValueError):
                return
            if message is None:
                return
            if message["type"] == "cancel":
                with self.lock:
                    self.cancels.append(message["ticket"])
                    self.request_seen.notify_all()
                    for action in self.actions.values():
                        if message["ticket"] in action.tickets and action.params.get("onDisconnect") == "cancel":
                            self.finish(action, "cancelled")
                continue
            assert message["type"] == "request", message
            assert set(message) == {"type", "ticket", "request"}, message
            assert len(message["ticket"]) == 32 and int(message["ticket"], 16) >= 0, message
            check("#/$defs/Request", message["request"])
            with self.lock:
                self.requests.append(message)
                self.request_seen.notify_all()
            handler = self.handler or self.handle
            threading.Thread(target=handler, args=(message["ticket"], message["request"]), daemon=True).start()

    def wait_for_request(self, count: int = 1) -> JSONObject:
        with self.lock:
            if not self.request_seen.wait_for(lambda: len(self.requests) >= count, WAIT):
                raise AssertionError(f"Firefox got {len(self.requests)} requests, expected {count}")
            return self.requests[count - 1]

    def wait_for_cancel(self) -> str:
        with self.lock:
            if not self.request_seen.wait_for(lambda: bool(self.cancels), WAIT):
                raise AssertionError("the host sent no cancel frame")
            return self.cancels[0]

    def progress(self, ticket: str, request: JSONObject, progress: JSONObject) -> None:
        check("#/$defs/Response", {"id": request["id"], "progress": progress})
        self.send({"type": "progress", "ticket": ticket, "progress": progress})
        with self.lock:
            self.progress_sent.append(progress)
            self.request_seen.notify_all()

    def wait_for_progress(self, count: int = 1) -> JSONObject:
        with self.lock:
            if not self.request_seen.wait_for(lambda: len(self.progress_sent) >= count, WAIT):
                raise AssertionError("Firefox sent no progress line")
            return self.progress_sent[count - 1]

    def respond(self, ticket: str, response: JSONObject) -> None:
        check("#/$defs/Response", response)
        self.send({"type": "response", "ticket": ticket, "response": response})

    def ok(self, ticket: str, request: JSONObject, result: JSONObject) -> None:
        check(method_schema(request["method"], "result"), result)
        self.respond(ticket, {"id": request["id"], "ok": True, "result": result})

    # The extension.

    def handle(self, ticket: str, request: JSONObject) -> None:
        if self.reply_delay:
            time.sleep(self.reply_delay)
        method = request["method"]
        params = request["params"]
        try:
            errors = list(validator(method_schema(method, "params")).iter_errors(params))
            if errors:
                raise ApiFailure("invalid_params", errors[0].message)
            result = getattr(self, "m_" + method.replace(".", "_"))(ticket, request, params)
        except ApiFailure as failure:
            self.respond(ticket, {"id": request["id"], "ok": False, "error": failure.error})
            return
        self.ok(ticket, request, result)

    def client_for(self, request: JSONObject, pending_ok: bool = False) -> JSONObject:
        auth = request.get("auth")
        client = self.clients.get(hashlib.sha256(auth.encode()).hexdigest()) if auth else None
        if client is None or (client["state"] != "paired" and not pending_ok):
            raise ApiFailure("unauthorized", "This client is not paired.")
        return client

    def pair_client(self, name: str, scopes: JSONObject | None = None) -> str:
        """Pairs a client directly and returns its token, as if the user had approved it."""
        token = secrets.token_hex(32)
        self.clients[hashlib.sha256(token.encode()).hexdigest()] = {
            "name": name,
            "state": "paired",
            "code": "",
            "write": True,
            "scopes": scopes or self.scopes(write=True),
        }
        return token

    def store_token(self, client: str, token: str) -> None:
        directory = self.root / "home/.context-tree/clients"
        directory.mkdir(parents=True, exist_ok=True)
        directory.parent.chmod(0o700)
        directory.chmod(0o700)
        path = directory / f"{client}.token"
        path.write_text(token + "\n")
        path.chmod(0o600)

    @staticmethod
    def scopes(write: bool = False, parked: bool = True) -> JSONObject:
        return {"allContexts": True, "contextIds": [], "notes": True, "parked": parked, "write": write}

    def approve_client(self, name: str, write: bool | None = None) -> None:
        deadline = time.monotonic() + WAIT
        while time.monotonic() < deadline:
            with self.lock:
                for client in self.clients.values():
                    if client["name"] == name and client["state"] == "pending":
                        client["state"] = "paired"
                        # Approving a pairing sent with a paired client's token replaces that client.
                        self.clients.pop(client.get("replaces") or "", None)
                        client["scopes"] = self.scopes(write=client["write"] if write is None else write)
                        return
            time.sleep(0.05)
        raise AssertionError(f"no pending client named {name}")

    def reject_clients(self) -> None:
        deadline = time.monotonic() + WAIT
        while time.monotonic() < deadline:
            with self.lock:
                pending = [digest for digest, client in self.clients.items() if client["state"] == "pending"]
                for digest in pending:
                    del self.clients[digest]
                if pending:
                    return
            time.sleep(0.05)
        raise AssertionError("no pending client")

    def approval(self) -> JSONObject:
        if self.auto_approve:
            return {"mode": "window", "auto": True, "expiresAt": NOW_MS + 300_000}
        return {"mode": "manual", "auto": False, "howTo": "Run “Approve action” in the command palette"}

    def find_context(self, client: JSONObject, ref: str) -> JSONObject:
        for context in self.visible(client):
            if ref in (context["id"], context["name"]):
                return context
        raise ApiFailure("not_found", "No such context.")

    def visible(self, client: JSONObject) -> list[JSONObject]:
        return [c for c in self.contexts if c["state"] == "open" or client["scopes"]["parked"]]

    @staticmethod
    def summary(context: JSONObject) -> JSONObject:
        return {key: context[key] for key in ("id", "name", "state")} | {"tabCount": len(context["tabs"])}

    def m_system_describe(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        return {"protocol": 3, "extensionVersion": "1.4.0", "methods": list(SCHEMA["methods"])}

    def m_client_pair(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        code = "-".join(secrets.token_hex(2) for _ in range(4))
        auth = request.get("auth")
        replaces = hashlib.sha256(auth.encode()).hexdigest() if auth else None
        with self.lock:
            if replaces and self.clients.get(replaces, {}).get("state") != "paired":
                raise ApiFailure("unauthorized", "This client is not paired.")
            self.clients[params["digest"]] = {
                "name": params["name"],
                "state": "pending",
                "code": code,
                "write": bool(params.get("write")),
                "replaces": replaces,
            }
        return {"code": code, "expiresAt": NOW_MS + 600_000}

    def m_client_status(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        client = self.client_for(request, pending_ok=True)
        if client["state"] == "pending":
            return {"state": "pending", "name": client["name"], "code": client["code"], "expiresAt": NOW_MS + 600_000}
        status = {"state": "paired", "name": client["name"], "scopes": client["scopes"], "approval": self.approval()}
        return status if self.data_allowed else {**status, "dataAllowed": False}

    def m_context_list(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        return {"contexts": [self.summary(context) for context in self.visible(self.client_for(request))]}

    def m_context_get(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        return self.find_context(self.client_for(request), params["context"])

    def m_context_open(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        context = self.find_context(self.client_for(request), params["context"])
        opened = context["state"] == "parked"
        context["state"] = "open"
        return {"context": {"id": context["id"], "name": context["name"]}, "opened": opened}

    def m_tab_focus(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        context = self.find_context(self.client_for(request), params["context"])
        if not any(tab["id"] == params["tabId"] for tab in context["tabs"]):
            raise ApiFailure("not_found", "No such tab.")
        return self.m_context_open(ticket, request, {"context": context["id"]})

    def m_tab_search(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        words = params["query"].casefold().split()
        hits = []
        for context in self.visible(self.client_for(request)):
            by_id = {tab["id"]: tab for tab in context["tabs"]}
            for tab in context["tabs"]:
                text = f"{tab['title']} {tab['url']} {tab.get('note', '')}".casefold()
                if all(word in text for word in words):
                    trail: list[str] = []
                    parent = tab["parentId"]
                    while parent in by_id:
                        trail.insert(0, by_id[parent]["title"])
                        parent = by_id[parent]["parentId"]
                    hits.append({"context": self.summary(context), "tab": tab, "trail": trail})
        return {"tabs": hits[: params.get("limit", 50)]}

    def m_action_submit(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        client = self.client_for(request)
        if not client["scopes"]["write"]:
            raise ApiFailure("forbidden", "This client may only read.")
        with self.lock:
            for action in self.actions.values():
                if action.client is client and action.params["idempotencyKey"] == params["idempotencyKey"]:
                    return action.result
            action = Action(secrets.token_hex(16), client, params)
            action.tickets.add(ticket)
            self.actions[action.id] = action
            if self.auto_approve:
                self.execute(action)
                return action.result
            action.result = self.pending(action)
        if params.get("wait") == "approval":
            return self.wait(ticket, request, action, params.get("waitMs", 60_000))
        return action.result

    def m_action_wait(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        action = self.action(request, params["actionId"])
        action.tickets.add(ticket)
        return self.wait(ticket, request, action, params.get("waitMs", 60_000))

    def m_action_get(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        client = self.client_for(request)
        if "actionId" in params:
            return self.action(request, params["actionId"]).result
        mine = [action for action in self.actions.values() if action.client is client]
        if not mine:
            raise ApiFailure("not_found", "No actions yet.")
        return mine[-1].result

    def m_action_cancel(self, ticket: str, request: JSONObject, params: JSONObject) -> JSONObject:
        action = self.action(request, params["actionId"])
        with self.lock:
            if action.state != "pending":
                raise ApiFailure("conflict", "The batch is no longer pending.")
            self.finish(action, "cancelled")
        return action.result

    def action(self, request: JSONObject, action_id: str) -> Action:
        client = self.client_for(request)
        action = self.actions.get(action_id)
        if action is None or action.client is not client:
            raise ApiFailure("not_found", "No such action.")
        return action

    def wait(self, ticket: str, request: JSONObject, action: Action, wait_ms: int) -> JSONObject:
        if action.state == "pending":
            self.progress(ticket, request, {"state": "pending", "actionId": action.id, "code": action.code})
        action.done.wait(wait_ms / 1000)
        return action.result

    @staticmethod
    def pending(action: Action) -> JSONObject:
        return {
            "actionId": action.id,
            "state": "pending",
            "executed": False,
            "code": action.code,
            "expiresAt": NOW_MS + 600_000,
            "approval": {"mode": "manual", "auto": False, "howTo": "Run “Approve action” in the command palette"},
            "next": {"method": "action.wait", "params": {"actionId": action.id, "waitMs": 120_000}},
        }

    def finish(self, action: Action, state: str) -> None:
        action.state = state
        action.result = {"actionId": action.id, "state": state, "executed": False}
        check(method_schema("action.get", "result"), action.result)
        action.done.set()

    def execute(self, action: Action) -> None:
        receipts = []
        for operation in action.params["operations"]:
            client = action.client
            source = self.find_context(client, operation.get("context") or operation["source"])
            ids = operation.get("tabIds") or [operation.get("tabId")]
            tabs = [tab for tab in source["tabs"] if tab["id"] in ids or operation.get("all")]
            receipt: JSONObject = {
                "type": operation["type"],
                "context": {"id": source["id"], "name": source["name"]},
                "tabs": [{"id": tab["id"], "title": tab["title"], "url": tab["url"]} for tab in tabs],
            }
            if operation["type"] == "close":
                source["tabs"] = [tab for tab in source["tabs"] if tab not in tabs]
            elif operation["type"] == "note":
                for tab in tabs:
                    tab["note"] = operation["note"]
            elif operation["type"] == "move":
                destination = self.find_context(client, operation["destination"])
                source["tabs"] = [tab for tab in source["tabs"] if tab not in tabs]
                destination["tabs"].extend(tabs)
                receipt["destination"] = {"id": destination["id"], "name": destination["name"]}
            receipts.append(receipt)
        action.state = "succeeded"
        action.result = {
            "actionId": action.id,
            "state": "succeeded",
            "executed": True,
            "approval": self.approval() if self.auto_approve else {"mode": "manual", "auto": False},
            "completed": len(receipts),
            "total": len(receipts),
            "operations": receipts,
        }
        action.done.set()

    def approve_action(self, action_id: str | None = None) -> Action:
        deadline = time.monotonic() + WAIT
        while time.monotonic() < deadline:
            with self.lock:
                pending = [a for a in self.actions.values() if a.state == "pending" and action_id in (None, a.id)]
                if pending:
                    self.execute(pending[0])
                    return pending[0]
            time.sleep(0.05)
        raise AssertionError("no pending action to approve")

    # Process.

    def close(self) -> int:
        assert self.process.stdin
        with self.write_lock:
            self.process.stdin.close()
        return self.process.wait(WAIT)

    def kill(self) -> None:
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait(WAIT)
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            if stream:
                with contextlib.suppress(OSError):
                    stream.close()


def socket_lines(root: Path, request: bytes) -> list[JSONObject]:
    """Sends one raw request line and returns every reply line up to the final one."""
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(WAIT)
        client.connect(str(root / "api.sock"))
        client.sendall(request)
        lines = []
        with client.makefile("rb") as replies:
            for line in replies:
                reply = json.loads(line)
                check("#/$defs/Response", reply)
                lines.append(reply)
                if "ok" in reply:
                    break
        return lines


class Future:
    def __init__(self, work: Callable[[], Any]) -> None:
        self.value: Any = None
        self.thread = threading.Thread(target=self.run, args=(work,), daemon=True)
        self.thread.start()

    def run(self, work: Callable[[], Any]) -> None:
        self.value = work()

    def result(self) -> Any:
        self.thread.join(WAIT * 3)
        return self.value


class BridgeTestCase(unittest.TestCase):
    def setUp(self) -> None:
        require_binary(self)
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.root = stack.enter_context(private_root())

    def firefox(self, *args: str, env: dict[str, str] | None = None, connect: bool = True) -> FakeFirefox:
        firefox = FakeFirefox(self.root, *args, env=env)
        self.addCleanup(firefox.kill)
        if connect:
            firefox.connect()
        return firefox

    def paired(self, firefox: FakeFirefox, client: str = "cli", **scopes: bool) -> str:
        token = firefox.pair_client(client, firefox.scopes(**scopes) if scopes else None)
        firefox.store_token(client, token)
        return token

    def token_file(self, client: str) -> Path:
        return self.root / f"home/.context-tree/clients/{client}.token"

    def cli(
        self, *args: str, env: dict[str, str] | None = None, stdin: str | None = None
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [str(BIN), *args],
            capture_output=True,
            text=True,
            timeout=WAIT * 3,
            env=env or bridge_env(self.root),
            input=stdin,
        )

    def write_plan(self, operations: object) -> str:
        path = self.root / "plan.json"
        path.write_text(json.dumps(operations))
        return str(path)

    def cli_async(self, *args: str) -> Future:
        return Future(lambda: self.cli(*args))
