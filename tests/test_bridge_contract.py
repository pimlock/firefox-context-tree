"""Black-box contract for any native bridge build.

Runs the bridge as a subprocess, plays Firefox over stdio and plays clients over the socket, so the same
tests cover bridge/bridge.py and a native binary. Point CONTEXT_TREE_BRIDGE_CMD at another build, e.g.
CONTEXT_TREE_BRIDGE_CMD=native/dist/context-tree.
"""

import contextlib
import hashlib
import json
import os
import select
import shlex
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from collections.abc import Iterator
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parent.parent
COMMAND = shlex.split(os.environ.get("CONTEXT_TREE_BRIDGE_CMD", "")) or [sys.executable, str(REPO / "bridge/bridge.py")]
IS_PYTHON_BRIDGE = COMMAND[-1].endswith("bridge.py")
EXTENSION = "context-tree@pimlock.github.io"
FRAME = struct.Struct("=I")
TOKEN = "a" * 64
READ_ONLY_ERROR = "The socket accepts paired read-only requests and supported action requests only."
WAIT = 10


def frame(payload: bytes) -> bytes:
    return FRAME.pack(len(payload)) + payload


@contextlib.contextmanager
def private_root() -> Iterator[Path]:
    # AF_UNIX paths are limited to about 104 bytes on macOS, so keep the directory short.
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="ctc-") as directory:
        root = Path(directory)
        root.chmod(0o700)
        yield root


def read_exact(stream: Any, size: int) -> bytes:
    data = b""
    deadline = time.monotonic() + WAIT
    while len(data) < size:
        ready, _, _ = select.select([stream], [], [], max(0, deadline - time.monotonic()))
        if not ready:
            raise TimeoutError(f"no data from the host after {WAIT}s")
        chunk = os.read(stream.fileno(), size - len(data))
        if not chunk:
            break
        data += chunk
    return data


class Firefox:
    """The extension's side of the native port: a running host process and its stdio."""

    def __init__(self, root: Path, *args: str, env: dict[str, str] | None = None) -> None:
        self.root = root
        self.process = subprocess.Popen(
            [*COMMAND, *(args or ("host",))],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env or bridge_env(root),
        )

    def send(self, value: object) -> None:
        self.send_raw(frame(json.dumps(value).encode()))

    def send_raw(self, data: bytes) -> None:
        assert self.process.stdin
        self.process.stdin.write(data)
        self.process.stdin.flush()

    def receive(self) -> Any:
        assert self.process.stdout
        header = read_exact(self.process.stdout, FRAME.size)
        if not header:
            return None
        (length,) = FRAME.unpack(header)
        return json.loads(read_exact(self.process.stdout, length))

    def connect(self) -> None:
        self.assertEqual(self.receive(), {"type": "hello", "protocol": 2})
        self.send({"type": "review-ready", "protocol": 2})
        self.assertEqual(self.receive(), {"type": "ready", "protocol": 2})

    def assertEqual(self, actual: object, expected: object) -> None:
        if actual != expected:
            raise AssertionError(f"{actual!r} != {expected!r}")

    def close(self) -> int:
        assert self.process.stdin
        self.process.stdin.close()
        return self.process.wait(WAIT)

    def kill(self) -> None:
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait(WAIT)
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            if stream:
                stream.close()


def bridge_env(root: Path, **extra: str) -> dict[str, str]:
    return {**os.environ, "CONTEXT_TREE_SOCKET": str(root / "api.sock"), "HOME": str(root / "home"), **extra}


def socket_request(root: Path, request: bytes) -> Any:
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(WAIT)
        client.connect(str(root / "api.sock"))
        client.sendall(request)
        with client.makefile("rb") as replies:
            return json.loads(replies.readline())


def write_private(path: Path, text: str) -> None:
    path.write_text(text)
    path.chmod(0o600)


class BridgeTestCase(unittest.TestCase):
    def setUp(self) -> None:
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.root = stack.enter_context(private_root())

    def host(self, *args: str, env: dict[str, str] | None = None) -> Firefox:
        firefox = Firefox(self.root, *args, env=env)
        self.addCleanup(firefox.kill)
        return firefox

    def cli(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [*COMMAND, *args], capture_output=True, text=True, timeout=WAIT * 2, env=bridge_env(self.root)
        )

    def cli_async(self, *args: str) -> "Future":
        return Future(lambda: self.cli(*args))


class Future:
    def __init__(self, work: Any) -> None:
        self.value: Any = None
        self.thread = threading.Thread(target=self.run, args=(work,), daemon=True)
        self.thread.start()

    def run(self, work: Any) -> None:
        self.value = work()

    def result(self) -> Any:
        self.thread.join(WAIT * 2)
        return self.value


class HostLifecycleTests(BridgeTestCase):
    def test_handshake_creates_an_owner_only_socket_and_cleans_up_when_firefox_closes(self):
        firefox = self.host()
        firefox.connect()
        info = (self.root / "api.sock").lstat()
        self.assertTrue(stat.S_ISSOCK(info.st_mode))
        self.assertEqual(stat.S_IMODE(info.st_mode) & 0o077, 0)
        self.assertEqual(firefox.close(), 0)
        self.assertFalse((self.root / "api.sock").exists())

    def test_firefox_launch_arguments_start_the_host(self):
        # Firefox runs the manifest's path with the manifest path and the extension ID as arguments.
        firefox = self.host("/tmp/context_tree.json", EXTENSION)
        if IS_PYTHON_BRIDGE:
            # bridge.py needs its `launch` wrapper for this; the wrapper ignores the arguments.
            firefox.kill()
            self.skipTest("bridge.py is started through its launch script")
        firefox.connect()

    def test_outdated_extension_is_rejected_without_creating_the_socket(self):
        firefox = self.host()
        firefox.receive()
        firefox.send({"type": "review-ready", "protocol": 1})
        self.assertNotEqual(firefox.process.wait(WAIT), 0)
        self.assertFalse((self.root / "api.sock").exists())

    def test_second_host_tells_the_extension_who_holds_the_lock(self):
        first = self.host()
        first.connect()
        second = self.host()
        reply = second.receive()
        self.assertEqual(reply["type"], "error")
        self.assertIn("already running", reply["error"])
        self.assertIn(f"PID {first.process.pid}", reply["error"])
        self.assertNotEqual(second.process.wait(WAIT), 0)
        self.assertTrue((self.root / "api.sock").is_socket())

    def test_sigterm_removes_the_socket(self):
        firefox = self.host()
        firefox.connect()
        firefox.process.send_signal(signal.SIGTERM)
        firefox.process.wait(WAIT)
        self.assertFalse((self.root / "api.sock").exists())

    def test_stale_socket_file_is_replaced(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stale:
            stale.bind(str(self.root / "api.sock"))
        firefox = self.host()
        firefox.connect()
        self.assertEqual(socket_request(self.root, b"{}\n"), {"ok": False, "error": READ_ONLY_ERROR})


class RelayTests(BridgeTestCase):
    def test_review_is_relayed_with_a_ticket_and_the_reply_printed(self):
        firefox = self.host()
        firefox.connect()
        write_private(self.root / "review.token", TOKEN + "\n")
        cli = self.cli_async("review")
        forwarded = firefox.receive()
        self.assertEqual(forwarded["request"], {"v": 2, "method": "review.tabs", "token": TOKEN})
        self.assertRegex(forwarded["id"], r"^[0-9a-f]{32}$")
        firefox.send({"id": forwarded["id"], "ok": True, "result": [{"id": "c1", "name": "Docs", "tabs": []}]})
        result = cli.result()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"ok": True, "result": [{"id": "c1", "name": "Docs", "tabs": []}]})

    def test_unsupported_and_malformed_requests_never_reach_firefox(self):
        firefox = self.host()
        firefox.connect()
        for request in (
            b'{"v":2,"method":"tab.close","params":{}}\n',
            b'{"v":1,"method":"review.tabs","token":"' + TOKEN.encode() + b'"}\n',
            b'{"v":2,"method":"review.tabs","token":"' + TOKEN.encode() + b'","extra":1}\n',
        ):
            reply = socket_request(self.root, request)
            self.assertFalse(reply["ok"], request)
        reply = socket_request(
            self.root, b'{"v":2,"method":"action.prepare","digest":"' + TOKEN.encode() + b'","operations":[NaN]}\n'
        )
        self.assertFalse(reply["ok"])
        # The host is still serving, and nothing was forwarded before this request.
        cli = Future(
            lambda: socket_request(self.root, b'{"v":2,"method":"review.tabs","token":"' + TOKEN.encode() + b'"}\n')
        )
        forwarded = firefox.receive()
        self.assertEqual(forwarded["request"]["method"], "review.tabs")
        firefox.send({"id": forwarded["id"], "ok": True, "result": []})
        self.assertEqual(cli.result(), {"ok": True, "result": []})

    def test_oversized_firefox_message_is_skipped(self):
        firefox = self.host()
        firefox.connect()
        cli = Future(
            lambda: socket_request(self.root, b'{"v":2,"method":"review.tabs","token":"' + TOKEN.encode() + b'"}\n')
        )
        forwarded = firefox.receive()
        firefox.send_raw(frame(b"x" * (1024 * 1024 + 1)))
        firefox.send({"id": forwarded["id"], "ok": True, "result": []})
        self.assertEqual(cli.result(), {"ok": True, "result": []})

    def test_concurrent_clients_get_their_own_replies(self):
        if IS_PYTHON_BRIDGE:
            self.skipTest("bridge.py serves one connection at a time")
        firefox = self.host()
        firefox.connect()
        request = b'{"v":2,"method":"review.tabs","token":"' + TOKEN.encode() + b'"}\n'
        first = Future(lambda: socket_request(self.root, request))
        second = Future(lambda: socket_request(self.root, request))
        tickets = [firefox.receive()["id"], firefox.receive()["id"]]
        for ticket in reversed(tickets):
            firefox.send({"id": ticket, "ok": True, "result": {"ticket": ticket}})
        replies = {first.result()["result"]["ticket"], second.result()["result"]["ticket"]}
        self.assertEqual(replies, set(tickets))


class CommandTests(BridgeTestCase):
    def test_commands_report_a_missing_host_with_exit_status_3(self):
        write_private(self.root / "review.token", TOKEN + "\n")
        result = self.cli("review")
        self.assertEqual(result.returncode, 3)
        self.assertIn("unavailable", result.stderr)

    def test_pair_review_stores_the_token_whose_digest_firefox_received(self):
        firefox = self.host()
        firefox.connect()
        cli = self.cli_async("pair-review")
        forwarded = firefox.receive()
        self.assertEqual(forwarded["request"]["method"], "review.pair")
        firefox.send({"id": forwarded["id"], "ok": True, "result": {}})
        result = cli.result()
        self.assertEqual(result.returncode, 0, result.stderr)
        token = (self.root / "review.token").read_text().strip()
        digest = hashlib.sha256(token.encode()).hexdigest()
        self.assertEqual(forwarded["request"]["digest"], digest)
        code = "-".join(digest[i : i + 4] for i in range(0, 16, 4))
        self.assertIn(f"Pairing code: {code}", result.stdout)
        self.assertEqual(stat.S_IMODE((self.root / "review.token").stat().st_mode), 0o600)

    def test_propose_then_execute_proves_the_same_request_credential(self):
        firefox = self.host()
        firefox.connect()
        plan = self.root / "plan.json"
        operations = [{"type": "note", "context": "Docs", "tabId": "t1", "note": "hi"}]
        plan.write_text(json.dumps(operations))
        request_id = "b" * 32

        cli = self.cli_async("propose", str(plan))
        forwarded = firefox.receive()
        self.assertEqual(forwarded["request"]["method"], "action.prepare")
        self.assertEqual(forwarded["request"]["operations"], operations)
        firefox.send({"id": forwarded["id"], "ok": True, "result": {"id": request_id, "state": "pending", "code": "x"}})
        result = cli.result()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["result"]["id"], request_id)
        self.assertIn("compare the code", result.stderr)

        cli = self.cli_async("execute", request_id)
        message = firefox.receive()
        executed = message["request"]
        self.assertEqual(executed["method"], "action.execute")
        self.assertEqual(executed["id"], request_id)
        self.assertEqual(hashlib.sha256(executed["token"].encode()).hexdigest(), forwarded["request"]["digest"])
        firefox.send({"id": message["id"], "ok": True, "result": {"id": request_id, "state": "succeeded"}})
        result = cli.result()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["result"]["state"], "succeeded")

    def test_execute_without_a_proposal_fails_before_contacting_firefox(self):
        result = self.cli("execute", "c" * 32)
        self.assertEqual(result.returncode, 1)
        self.assertIn("Propose a request first", result.stderr)


@unittest.skipUnless(sys.platform == "darwin", "install targets macOS in bridge.py")
class InstallTests(BridgeTestCase):
    def test_install_registers_a_manifest_that_starts_the_host(self):
        (self.root / "home").mkdir()
        env = bridge_env(self.root)
        result = subprocess.run([*COMMAND, "install"], capture_output=True, text=True, timeout=WAIT * 2, env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest_path = self.root / "home/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json"
        manifest = json.loads(manifest_path.read_text())
        self.assertEqual(manifest["name"], "context_tree")
        self.assertEqual(manifest["type"], "stdio")
        self.assertEqual(manifest["allowed_extensions"], [EXTENSION])
        self.assertTrue(os.access(manifest["path"], os.X_OK))

        launched = subprocess.Popen(
            [manifest["path"], str(manifest_path), EXTENSION],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
        )
        try:
            assert launched.stdout
            header = read_exact(launched.stdout, FRAME.size)
            (length,) = FRAME.unpack(header)
            self.assertEqual(json.loads(read_exact(launched.stdout, length)), {"type": "hello", "protocol": 2})
        finally:
            launched.kill()
            launched.wait(WAIT)
            for stream in (launched.stdin, launched.stdout, launched.stderr):
                if stream:
                    stream.close()

        doctor = subprocess.run([*COMMAND, "doctor"], capture_output=True, text=True, timeout=WAIT * 2, env=env)
        self.assertEqual(doctor.returncode, 0, doctor.stdout + doctor.stderr)


if __name__ == "__main__":
    unittest.main()
