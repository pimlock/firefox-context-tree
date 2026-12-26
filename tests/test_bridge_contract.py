"""Black-box contract for the context-tree binary: host, relay and command line, against a fake Firefox.

The whole flow, as a user and the extension see it:

1. Firefox starts the binary through the native messaging manifest. The host says hello with protocols [3];
   the extension accepts (or says it is incompatible, or, if it is too old to know protocol 3, says nothing).
2. Once it holds the lock and listens on ~/.context-tree/api.sock, the host says ready.
3. Each client connection carries one request line. The host checks the envelope, forwards it with a ticket,
   relays progress lines and the final response unchanged, and sends cancel if the client leaves early.
4. The command line pairs a named client (its token lives in ~/.context-tree/clients/NAME.token), reads contexts
   and tabs, and submits changes, which run at once when auto-approved or wait for approval in Firefox.
"""

import hashlib
import json
import os
import re
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import sys
import time
import unittest
from pathlib import Path
from typing import Any, ClassVar

from bridge_fixture import (
    BIN,
    CHROME_ORIGIN,
    CONNECT_PLACE,
    CONNECT_SWITCH,
    EXTENSION,
    FRAME,
    REPO,
    WAIT,
    BridgeTestCase,
    FakeFirefox,
    Future,
    JSONObject,
    bridge_env,
    check,
    frame,
    read_exact,
    socket_lines,
)

TOKEN = "a" * 64


def request(method: str, params: object = None, request_id: str = "r1", **extra: object) -> bytes:
    body = {"v": 3, "id": request_id, "method": method, "params": params if params is not None else {}, **extra}
    return json.dumps(body).encode() + b"\n"


class HandshakeTests(BridgeTestCase):
    def test_handshake_offers_protocol_3_then_listens_on_an_owner_only_socket(self):
        firefox = self.firefox(connect=False)
        hello = firefox.hello()
        self.assertEqual(hello["type"], "hello")
        self.assertEqual(hello["protocols"], [3])
        self.assertIsInstance(hello["hostVersion"], str)
        self.assertEqual(hello["program"], shlex.quote(str(BIN.resolve())), "the command Settings shows")
        self.assertFalse((self.root / "api.sock").exists(), "the socket waits for the extension to accept")
        firefox.send({"type": "accept", "protocol": 3, "extensionVersion": "1.4.0"})
        self.assertEqual(firefox.receive(), {"type": "ready", "protocol": 3})
        info = (self.root / "api.sock").lstat()
        self.assertTrue(stat.S_ISSOCK(info.st_mode))
        self.assertEqual(stat.S_IMODE(info.st_mode) & 0o077, 0)
        status = json.loads((self.root / "api.status").read_text())
        self.assertEqual((status["ok"], status["extensionVersion"]), (True, "1.4.0"))
        self.assertEqual(firefox.close(), 0)
        self.assertFalse((self.root / "api.sock").exists())

    def test_firefox_launch_arguments_start_the_host(self):
        # Firefox runs the manifest's path with the manifest path and the extension ID as arguments.
        self.firefox("/tmp/context_tree.json", EXTENSION)

    def test_an_extension_that_only_knows_older_protocols_gets_told_to_update(self):
        firefox = self.firefox(connect=False)
        firefox.hello()
        firefox.send({"type": "incompatible", "protocols": [2]})
        self.assertNotEqual(firefox.process.wait(WAIT), 0)
        self.assertFalse((self.root / "api.sock").exists())
        assert firefox.process.stderr
        self.assertIn("Update the extension", firefox.process.stderr.read().decode())
        result = self.cli("contexts")
        self.assertEqual(result.returncode, 3)
        self.assertIn("Update the extension", result.stderr)
        doctor = self.cli("doctor")
        self.assertIn("Update the extension", doctor.stdout)

    def test_a_newer_extension_asks_for_a_newer_host(self):
        firefox = self.firefox(connect=False)
        firefox.hello()
        firefox.send({"type": "incompatible", "protocols": [4]})
        self.assertNotEqual(firefox.process.wait(WAIT), 0)
        assert firefox.process.stderr
        self.assertIn("Update the host", firefox.process.stderr.read().decode())

    def test_an_extension_that_ignores_hello_is_reported_as_too_old(self):
        # A protocol 2 extension ignores the array form of hello, so the host hears nothing for 5 seconds.
        firefox = self.firefox(connect=False)
        firefox.hello()
        started = time.monotonic()
        self.assertNotEqual(firefox.process.wait(WAIT), 0)
        self.assertGreaterEqual(time.monotonic() - started, 4)
        self.assertFalse((self.root / "api.sock").exists())
        status = json.loads((self.root / "api.status").read_text())
        self.assertFalse(status["ok"])
        self.assertIn("did not answer this host. Reload the extension in Firefox, or restart", status["message"])
        self.assertIn("If that does not help, it is too old for this host. Update the extension", status["message"])

    def test_second_host_tells_the_extension_who_holds_the_lock(self):
        first = self.firefox()
        second = self.firefox(connect=False)
        second.hello()
        second.send({"type": "accept", "protocol": 3, "extensionVersion": "1.4.0"})
        reply = second.receive()
        self.assertEqual(reply["type"], "error")
        self.assertIn("already running", reply["error"])
        self.assertIn(f"PID {first.process.pid}", reply["error"])
        self.assertEqual((reply["code"], reply["details"]), ("alreadyRunning", {"pid": first.process.pid}))
        self.assertNotEqual(second.process.wait(WAIT), 0)
        self.assertTrue((self.root / "api.sock").is_socket())

    def test_the_doctor_command_settings_shows_fits_the_browser_and_platform(self):
        self.firefox()
        installed = self.root / "home/.local/bin/context-tree"
        installed.parent.mkdir(parents=True)
        shutil.copy2(BIN, installed)
        firefox_args = [str(self.root / "context_tree.json"), EXTENSION]
        doctor = "`~/.local/bin/context-tree doctor` shows"
        # The test is no browser the host knows, so for Chrome's arguments it has no `--browser` to suggest.
        for args, expected in ((firefox_args, doctor), ([CHROME_ORIGIN], None)):
            second = FakeFirefox(self.root, *args, binary=installed)
            self.addCleanup(second.kill)
            second.hello()
            second.send({"type": "accept", "protocol": 3, "extensionVersion": "1.4.0"})
            error = second.receive()["error"]
            self.assertIn("already running", error)
            self.assertIn("probably for another browser or profile. Close that browser or profile, or", error)
            self.assertNotIn("Firefox", error, "any browser's host may hold the lock")
            if expected:
                self.assertIn(expected, error)
            else:
                self.assertNotIn("doctor", error, "plain doctor checks Firefox's registration")

    def start(self, binary: Path = BIN, **env: str) -> tuple[FakeFirefox, JSONObject, JSONObject]:
        """Starts a host that the extension accepts; returns it with its hello and its next message."""
        host = FakeFirefox(self.root, env=bridge_env(self.root, **env), binary=binary)
        self.addCleanup(host.kill)
        hello = host.hello()
        host.send({"type": "accept", "protocol": 3, "extensionVersion": "1.4.0"})
        return host, hello, host.receive()

    def test_the_host_reports_a_command_that_works_when_pasted(self):
        for folder, program in (
            ("home/.local/bin", "~/.local/bin/context-tree"),
            ("home/my tools", "~/'my tools/context-tree'"),
            ("it's my dir", f"'{self.root}/it'\\''s my dir/context-tree'"),
        ):
            with self.subTest(folder):
                binary = self.root / folder / "context-tree"
                binary.parent.mkdir(parents=True)
                shutil.copy2(BIN, binary)
                host, hello, ready = self.start(binary)
                self.assertEqual(ready, {"type": "ready", "protocol": 3})
                self.assertEqual(hello["program"], program)
                host.serve()
                env = bridge_env(self.root, PATH="/usr/bin:/bin")
                shell = ["sh", "-c", f"{hello['program']} doctor --json"]
                doctor = subprocess.run(shell, capture_output=True, text=True, env=env, timeout=WAIT)
                self.assertIn("checks", json.loads(doctor.stdout), doctor.stderr)
                host.close()

    def test_an_error_has_a_code_and_details_to_translate_and_a_sentence_for_older_extensions(self):
        shared = self.root / "shared"
        shared.mkdir()
        shared.chmod(0o755)
        locked = self.root / "locked"
        locked.mkdir(mode=0o500)
        taken = self.root / "taken"
        taken.mkdir(mode=0o700)
        (taken / "api.sock").write_text("not a socket")
        long = self.root / ("x" * 120)
        for socket_path, code, details, sentence in (
            (shared / "api.sock", "folderNotPrivate", {"path": str(shared)}, "must be a private directory"),
            (taken / "api.sock", "notASocket", {"path": str(taken / "api.sock")}, "is not a socket"),
            (locked / "new/api.sock", "fileError", {"path": str(locked / "new"), "errno": 13}, "Cannot create"),
            (locked / "api.sock", "fileError", {"path": str(locked / "api.lock"), "errno": 13}, "Cannot open"),
            (long / "api.sock", None, None, "Cannot listen on"),
        ):
            with self.subTest(sentence):
                if code == "fileError" and os.geteuid() == 0:
                    self.skipTest("root may write anywhere")
                host, _, error = self.start(CONTEXT_TREE_SOCKET=str(socket_path))
                self.assertEqual(error["type"], "error")
                self.assertIn(sentence, error["error"])
                self.assertEqual((error.get("code"), error.get("details")), (code, details))
                self.assertNotEqual(host.process.wait(WAIT), 0)

    def test_sigterm_removes_the_socket(self):
        firefox = self.firefox()
        firefox.process.send_signal(signal.SIGTERM)
        firefox.process.wait(WAIT)
        self.assertFalse((self.root / "api.sock").exists())

    def test_stale_socket_file_is_replaced(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stale:
            stale.bind(str(self.root / "api.sock"))
        self.firefox()
        [reply] = socket_lines(self.root, b"{}\n")
        self.assertEqual(reply["error"]["code"], "invalid_request")


class RelayTests(BridgeTestCase):
    def test_requests_are_forwarded_with_a_ticket_and_replies_relayed_unchanged(self):
        firefox = self.firefox()
        firefox.handler = lambda ticket, req: firefox.respond(
            ticket, {"id": req["id"], "ok": True, "result": {"ticket": ticket, "extra": [1, "two"]}}
        )
        line = request("context.list", auth=TOKEN)
        [reply] = socket_lines(self.root, line)
        forwarded = firefox.wait_for_request()
        self.assertEqual(forwarded["request"], json.loads(line))
        self.assertEqual(
            reply, {"id": "r1", "ok": True, "result": {"ticket": forwarded["ticket"], "extra": [1, "two"]}}
        )

    def test_envelope_failures_are_answered_by_the_host_and_never_reach_firefox(self):
        firefox = self.firefox()
        cases = [
            (b"not json\n", None, "invalid_request"),
            (b'{"v":3,"id":"d1","id":"d2","method":"context.list","params":{}}\n', None, "invalid_request"),
            (b'{"v":3,"id":"n1","method":"tab.search","params":{"limit":NaN}}\n', None, "invalid_request"),
            (request("tab.close", request_id="u1"), "u1", "unknown_method"),
            (request("context.list", request_id="a1", auth="ABC"), "a1", "invalid_request"),
            (
                json.dumps({"v": 2, "id": "v2", "method": "context.list", "params": {}}).encode() + b"\n",
                "v2",
                "invalid_request",
            ),
            (
                json.dumps({"v": 3, "id": "p1", "method": "context.list", "params": []}).encode() + b"\n",
                "p1",
                "invalid_request",
            ),
            (
                json.dumps({"v": 3, "id": "x1", "method": "context.list", "params": {}, "token": "x"}).encode() + b"\n",
                "x1",
                "invalid_request",
            ),
            (b" " * (1024 * 1024 + 10) + b"\n", None, "invalid_request"),
        ]
        for line, request_id, code in cases:
            [reply] = socket_lines(self.root, line)
            self.assertEqual((reply["id"], reply["ok"], reply["error"]["code"]), (request_id, False, code), line[:80])
        firefox.handler = lambda ticket, req: firefox.ok(
            ticket, req, {"protocol": 3, "extensionVersion": "1", "methods": []}
        )
        socket_lines(self.root, request("system.describe"))
        self.assertEqual(firefox.wait_for_request()["request"]["method"], "system.describe")
        self.assertEqual(len(firefox.requests), 1)

    def test_progress_lines_come_before_the_final_reply(self):
        firefox = self.firefox()

        def handler(ticket, req):
            firefox.progress(ticket, req, {"state": "pending", "code": "4f2a-91c0"})
            firefox.progress(ticket, req, {"state": "running"})
            firefox.respond(ticket, {"id": req["id"], "ok": True, "result": {"done": True}})

        firefox.handler = handler
        lines = socket_lines(self.root, request("action.wait", {"actionId": "b" * 32, "waitMs": 1000}, auth=TOKEN))
        self.assertEqual(
            lines,
            [
                {"id": "r1", "progress": {"state": "pending", "code": "4f2a-91c0"}},
                {"id": "r1", "progress": {"state": "running"}},
                {"id": "r1", "ok": True, "result": {"done": True}},
            ],
        )

    def test_a_client_that_leaves_early_gets_its_request_cancelled(self):
        firefox = self.firefox()
        firefox.handler = lambda ticket, req: None
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.connect(str(self.root / "api.sock"))
            client.sendall(request("action.wait", {"actionId": "b" * 32}, auth=TOKEN))
            ticket = firefox.wait_for_request()["ticket"]
        self.assertEqual(firefox.wait_for_cancel(), ticket)

    def test_a_client_that_only_closes_its_sending_side_still_gets_the_reply(self):
        firefox = self.firefox()

        def handler(ticket, req):
            time.sleep(0.5)
            firefox.respond(ticket, {"id": req["id"], "ok": True, "result": {"after": "half-close"}})

        firefox.handler = handler
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(WAIT)
            client.connect(str(self.root / "api.sock"))
            client.sendall(request("context.list", auth=TOKEN))
            client.shutdown(socket.SHUT_WR)
            with client.makefile("rb") as replies:
                lines = [json.loads(line) for line in replies]
        self.assertEqual(lines, [{"id": "r1", "ok": True, "result": {"after": "half-close"}}])
        self.assertEqual(firefox.cancels, [])

    def test_a_request_too_large_to_pass_to_firefox_is_invalid_and_not_retryable(self):
        firefox = self.firefox()
        head = b'{"v":3,"id":"big","method":"context.list","params":{"pad":"'
        tail = b'"}}'
        line = head + b"x" * (1024 * 1024 - len(head) - len(tail) - 10) + tail + b"\n"
        [reply] = socket_lines(self.root, line)
        self.assertEqual(
            (reply["id"], reply["error"]["code"], reply["error"]["retryable"]), ("big", "invalid_request", False)
        )
        self.assertEqual(firefox.requests, [])

    def test_unanswered_requests_time_out_after_the_base_time_plus_wait_ms(self):
        # CONTEXT_TREE_TIMEOUT_MS shortens the 30-second base so the test runs quickly.
        firefox = self.firefox(env=bridge_env(self.root, CONTEXT_TREE_TIMEOUT_MS="1000"))
        answered = []

        def handler(ticket, req):
            time.sleep(2)
            answered.append(req["id"])
            firefox.respond(ticket, {"id": req["id"], "ok": True, "result": {}})

        firefox.handler = handler
        started = time.monotonic()
        [reply] = socket_lines(self.root, request("context.list", request_id="plain", auth=TOKEN))
        self.assertEqual(
            (reply["id"], reply["error"]["code"], reply["error"]["retryable"]), ("plain", "unavailable", True)
        )
        self.assertLess(time.monotonic() - started, 1.9)
        self.assertEqual(firefox.wait_for_cancel(), firefox.requests[0]["ticket"], "Firefox drops unwanted work")
        [reply] = socket_lines(
            self.root, request("action.wait", {"actionId": "b" * 32, "waitMs": 1500}, "waits", auth=TOKEN)
        )
        self.assertEqual(reply, {"id": "waits", "ok": True, "result": {}})

    def test_concurrent_clients_get_their_own_replies(self):
        firefox = self.firefox()
        seen = []

        def handler(ticket, req):
            seen.append((ticket, req))
            if len(seen) == 2:
                for t, r in reversed(seen):
                    firefox.respond(t, {"id": r["id"], "ok": True, "result": {"ticket": t}})

        firefox.handler = handler
        first = Future(lambda: socket_lines(self.root, request("context.list", request_id="one", auth=TOKEN)))
        second = Future(lambda: socket_lines(self.root, request("context.list", request_id="two", auth=TOKEN)))
        replies = {reply["id"]: reply["result"]["ticket"] for reply in first.result() + second.result()}
        self.assertEqual(replies, {req["id"]: ticket for ticket, req in seen})

    def test_oversized_firefox_message_is_skipped(self):
        firefox = self.firefox()

        def handler(ticket, req):
            firefox.send_raw(frame(b"x" * (1024 * 1024 + 1)))
            firefox.respond(ticket, {"id": req["id"], "ok": True, "result": {}})

        firefox.handler = handler
        self.assertEqual(
            socket_lines(self.root, request("context.list", auth=TOKEN)), [{"id": "r1", "ok": True, "result": {}}]
        )


class PairingTests(BridgeTestCase):
    def test_pair_stores_a_private_token_and_waits_for_approval_in_firefox(self):
        firefox = self.firefox()
        cli = self.cli_async("pair")
        firefox.approve_client("Command line")
        result = cli.result()
        self.assertEqual(result.returncode, 0, result.stderr)
        pair = next(r["request"] for r in firefox.requests if r["request"]["method"] == "client.pair")
        self.assertNotIn("auth", pair)
        self.assertEqual(pair["params"]["name"], "Command line")
        self.assertNotIn("write", pair["params"])
        token_file = self.root / "home/.context-tree/clients/cli.token"
        token = token_file.read_text().strip()
        self.assertEqual(hashlib.sha256(token.encode()).hexdigest(), pair["params"]["digest"])
        self.assertEqual(stat.S_IMODE(token_file.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(token_file.parent.stat().st_mode), 0o700)
        code = firefox.clients[pair["params"]["digest"]]["code"]
        self.assertIn(f"Pairing code: {code}", result.stdout)
        self.assertIn("Paired cli: reads all contexts", result.stdout)
        status = [r["request"] for r in firefox.requests if r["request"]["method"] == "client.status"]
        self.assertTrue(status and all(r["auth"] == token for r in status))

    def test_status_doctor_and_pair_say_when_firefox_does_not_allow_sharing_tabs(self):
        firefox = self.firefox()
        self.paired(firefox)
        self.assertEqual(self.cli("setup", "--no-pair").returncode, 0)
        problem = "In Firefox, open Context Tree Settings → Tools and agents and choose “Allow in Firefox”."
        for args in (["status"], ["doctor"], ["pair"]):
            result = self.cli(*args)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertNotIn(problem, result.stdout + result.stderr)
        firefox.data_allowed = False
        status = self.cli("status")
        self.assertEqual(status.returncode, 5)
        self.assertIn("is paired as", status.stdout)
        self.assertIn(problem, status.stderr)
        reply = self.cli("status", "--json")
        self.assertEqual(reply.returncode, 5)
        self.assertIs(json.loads(reply.stdout)["status"]["dataAllowed"], False)
        doctor = self.cli("doctor")
        self.assertEqual(doctor.returncode, 1)
        self.assertIn("FAIL Firefox does not allow Context Tree to share tabs with tools", doctor.stdout)
        self.assertIn(problem, doctor.stdout)
        self.assertIn(problem, self.cli("pair").stdout)

    def test_a_name_loses_direction_marks_and_control_characters(self):
        firefox = self.firefox()

        def sent() -> str:
            return str(firefox.requests[-1]["request"]["params"]["name"])

        scrambled = "\u202eA\u2066ge\u200fnt\u061c\u0007\n\tone\u2028\u2069 "
        result = self.cli("pair", "one", "--no-wait", "--name", scrambled)
        self.assertEqual((result.returncode, sent()), (0, "Agent  one"))
        self.assertIn("what “Agent  one” may read", result.stdout)
        # A tool with its own client for the socket. The extension may be one that shows the name as it gets it.
        params = {"name": scrambled, "digest": "c" * 64}
        self.assertEqual(self.cli("call", "client.pair", json.dumps(params)).returncode, 0)
        self.assertEqual(sent(), "Agent  one")
        for name in (
            "עוזר הדפדפן",
            "مساعد المتصفح ۲",
            "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645",
            "浏览器助手",
            "Przeglądarka 👩\u200d💻",
        ):
            with self.subTest(name):
                self.assertEqual(self.cli("pair", "two", "--force", "--no-wait", "--name", name).returncode, 0)
                self.assertEqual(sent(), name)
        count = len(firefox.requests)
        empty = self.cli("pair", "three", "--no-wait", "--name", "\u202e\u200f")
        self.assertEqual(empty.returncode, 2, empty.stdout)
        self.assertIn("--name", empty.stderr)
        for name in ("\u200b", "\u200c\u200d", "\u3164", "\u2800\u00ad"):
            with self.subTest(ascii(name)):
                self.assertEqual(self.cli("pair", "three", "--no-wait", "--name", name).returncode, 2)
        self.assertEqual(len(firefox.requests), count, "nothing was asked")
        # Each extension refuses an empty name, and one up to 0.30.0 would take an invisible one.
        params["name"] = "\u200b\u200d"
        self.cli("call", "client.pair", json.dumps(params))
        self.assertEqual(sent(), "")

    def test_status_json_is_one_document_in_every_state(self):
        firefox = self.firefox()

        def status(client: str) -> tuple[int, dict[str, Any], str | None]:
            text = self.cli("status", "--client", client)
            reply = self.cli("status", "--json", "--client", client)
            self.assertEqual(reply.stderr, "")
            self.assertEqual(reply.returncode, text.returncode, "the same exit code as without --json")
            document = json.loads(reply.stdout)
            self.assertEqual((document["client"], document["extension"]["protocol"]), (client, 3))
            error = document.get("error")
            if error:
                self.assertEqual(text.stderr, f"error: {error['message']}\n")
                self.assertEqual(error["kind"], "not_authorized")
            return reply.returncode, document["status"], error and error["message"]

        code, state, message = status("fresh")
        self.assertEqual((code, state), (5, {"state": "unpaired"}))
        self.assertIn("pair fresh", message or "")

        self.assertEqual(self.cli("pair", "waiting", "--no-wait").returncode, 0)
        code, state, message = status("waiting")
        self.assertEqual((code, state["state"]), (5, "pending"))
        self.assertIn(state["code"], message or "")

        firefox.store_token("unknown", "b" * 64)
        code, state, message = status("unknown")
        self.assertEqual((code, state["state"], state["error"]["code"]), (5, "unpaired", "unauthorized"))
        self.assertIn("revoked or never approved", message or "")

        self.paired(firefox, "known")
        code, state, message = status("known")
        self.assertEqual((code, state["state"], message), (0, "paired", None))
        firefox.data_allowed = False
        code, state, message = status("known")
        self.assertEqual((code, state["dataAllowed"]), (5, False))
        self.assertIn("Allow in Firefox", message or "")

    def test_pair_no_wait_then_status_reports_pending_then_paired(self):
        firefox = self.firefox()
        result = self.cli("pair", "claude-code", "--write", "--no-wait")
        self.assertEqual(result.returncode, 0, result.stderr)
        pair = firefox.requests[0]["request"]["params"]
        self.assertEqual((pair["name"], pair["write"]), ("claude-code", True))
        pending = self.cli("status", "--client", "claude-code")
        self.assertEqual(pending.returncode, 5)
        self.assertIn("waiting for approval", pending.stderr)
        firefox.approve_client("claude-code")
        paired = self.cli("status", "--client", "claude-code")
        self.assertEqual(paired.returncode, 0, paired.stderr)
        self.assertIn("Connected to Context Tree 1.4.0 (protocol 3)", paired.stdout)
        self.assertIn("may propose changes", paired.stdout)

    def test_a_rejected_pairing_exits_5(self):
        firefox = self.firefox()
        cli = self.cli_async("pair")
        firefox.reject_clients()
        result = cli.result()
        self.assertEqual(result.returncode, 5, result.stdout + result.stderr)
        self.assertIn("did not approve", result.stderr)

    def test_asking_for_write_access_keeps_the_old_token_working_until_firefox_approves(self):
        firefox = self.firefox()
        old = firefox.pair_client("Command line", firefox.scopes(write=False))
        firefox.store_token("cli", old)
        clients = self.root / "home/.context-tree/clients"
        result = self.cli("pair", "--write", "--no-wait")
        self.assertEqual(result.returncode, 0, result.stderr)
        pair = next(r["request"] for r in firefox.requests if r["request"]["method"] == "client.pair")
        self.assertEqual(pair["auth"], old)
        self.assertEqual((clients / "cli.token").read_text().strip(), old)
        new = (clients / "cli.pending").read_text().strip()
        self.assertEqual(hashlib.sha256(new.encode()).hexdigest(), pair["params"]["digest"])
        self.assertEqual(stat.S_IMODE((clients / "cli.pending").stat().st_mode), 0o600)
        self.assertEqual(self.cli("contexts").returncode, 0)
        waiting = self.cli("pair", "--write", "--no-wait", "--json")
        self.assertEqual(json.loads(waiting.stdout)["code"], firefox.clients[pair["params"]["digest"]]["code"])
        self.assertEqual(sum(r["request"]["method"] == "client.pair" for r in firefox.requests), 1)
        firefox.approve_client("Command line")
        status = self.cli("status")
        self.assertEqual(status.returncode, 0, status.stderr)
        self.assertIn("may propose changes", status.stdout)
        self.assertEqual((clients / "cli.token").read_text().strip(), new)
        self.assertFalse((clients / "cli.pending").exists())

    def test_a_rejected_request_for_more_access_leaves_the_old_pairing_in_place(self):
        firefox = self.firefox()
        old = firefox.pair_client("Command line", firefox.scopes(write=False))
        firefox.store_token("cli", old)
        self.assertEqual(self.cli("pair", "--write", "--no-wait").returncode, 0)
        firefox.reject_clients()
        status = self.cli("status")
        self.assertEqual(status.returncode, 0, status.stderr)
        self.assertIn("read-only", status.stdout)
        clients = self.root / "home/.context-tree/clients"
        self.assertEqual((clients / "cli.token").read_text().strip(), old)
        self.assertFalse((clients / "cli.pending").exists())

    def test_pair_takes_the_client_name_as_its_argument(self):
        firefox = self.firefox()
        result = self.cli("pair", "alfred", "--no-wait")
        self.assertEqual(result.returncode, 0, result.stderr)
        pair = next(r["request"] for r in firefox.requests if r["request"]["method"] == "client.pair")
        self.assertEqual(pair["params"]["name"], "Alfred")
        self.assertTrue(self.token_file("alfred").exists())
        self.assertEqual(self.cli("pair", "alfred", "--client", "cli").returncode, 2)
        self.assertEqual(self.cli("pair", "a", "b").returncode, 2)

    def test_unpaired_clients_exit_5_with_the_command_to_run(self):
        self.firefox()
        result = self.cli("contexts", "--client", "alfred")
        self.assertEqual(result.returncode, 5)
        self.assertIn("context-tree pair alfred", result.stderr)
        result = self.cli("contexts", "--json")
        self.assertEqual(result.returncode, 5)
        self.assertEqual(json.loads(result.stdout)["error"]["kind"], "not_authorized")


class AgentTests(BridgeTestCase):
    """An agent with a shell shares the command line's access: it reads the guide, pairs itself, and follows errors."""

    SKILL = Path(__file__).resolve().parents[1] / ".agents/skills/manage-context-tree/SKILL.md"

    def test_the_guide_is_built_in_and_installs_as_a_skill(self):
        self.assertIn("AI agents: run `context-tree agents`", self.cli("--help").stdout)
        guide = self.cli("agents")
        self.assertEqual(guide.returncode, 0, guide.stderr)
        self.assertTrue(guide.stdout.startswith("# Manage Context Tree\n"), guide.stdout[:80])
        self.assertNotIn("--client", guide.stdout)
        # Where the guide names the browsers, it names both. Everywhere else it serves the user of either.
        for line in self.SKILL.read_text().splitlines():
            if "Firefox" in line:
                self.assertRegex(line, "Firefox,? or Chrome")
                self.assertEqual(line.count("Firefox"), 1, line)
        installed = self.cli("agents", "--install")
        self.assertEqual(installed.returncode, 0, installed.stderr)
        for base in (".claude/skills", ".agents/skills"):
            path = self.root / "home" / base / "manage-context-tree/SKILL.md"
            self.assertEqual(path.read_text(), self.SKILL.read_text())
            self.assertIn(f"Installed {path}", installed.stdout)
        self.assertIn("Updated", self.cli("agents", "--install").stdout)

    def test_an_agent_pairs_itself_by_following_the_errors(self):
        firefox = self.firefox()
        unpaired = self.cli("contexts")
        self.assertEqual(unpaired.returncode, 5)
        self.assertIn("`context-tree pair --write --no-wait`", unpaired.stderr)

        started = self.cli("pair", "--write", "--no-wait")
        self.assertEqual(started.returncode, 0, started.stderr)
        [pair] = [r["request"] for r in firefox.requests if r["request"]["method"] == "client.pair"]
        code = firefox.clients[pair["params"]["digest"]]["code"]
        self.assertIn(f"Pairing code: {code}", started.stdout)

        waiting = self.cli("contexts")
        self.assertEqual(waiting.returncode, 5)
        self.assertIn(f"waits for approval in Firefox: code {code}", waiting.stderr)
        again = self.cli("pair", "--write", "--no-wait")
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn(f"Pairing code: {code}", again.stdout)
        self.assertEqual(sum(r["request"]["method"] == "client.pair" for r in firefox.requests), 1)

        firefox.approve_client("Command line")
        finished = self.cli("pair", "--write", "--wait", "5")
        self.assertEqual(finished.returncode, 0, finished.stderr)
        self.assertEqual(self.cli("contexts").returncode, 0)

    def test_a_read_only_agent_is_told_how_to_ask_for_write_access(self):
        firefox = self.firefox()
        self.paired(firefox, write=False)
        result = self.cli("apply", "-", stdin=json.dumps([{"type": "close", "context": "c9", "all": True}]))
        self.assertEqual(result.returncode, 5)
        self.assertIn("may only read", result.stderr)
        self.assertIn("To propose changes, run `context-tree pair --write --no-wait`", result.stderr)


class ReadCommandTests(BridgeTestCase):
    def test_commands_report_a_missing_host_with_exit_status_3(self):
        result = self.cli("contexts")
        self.assertEqual(result.returncode, 3)
        self.assertIn("not connected", result.stderr)

    def test_contexts_context_and_search(self):
        firefox = self.firefox()
        token = self.paired(firefox)
        contexts = self.cli("contexts")
        self.assertEqual(contexts.returncode, 0, contexts.stderr)
        self.assertIn("PR reviews", contexts.stdout)
        self.assertIn("parked", contexts.stdout)
        listed = self.cli("contexts", "--json")
        self.assertEqual([c["id"] for c in json.loads(listed.stdout)["contexts"]], ["c9", "c3", "c2"])
        self.assertEqual(firefox.requests[0]["request"]["auth"], token)

        tree = self.cli("context", "PR reviews")
        self.assertEqual(tree.returncode, 0, tree.stderr)
        lines = tree.stdout.splitlines()
        self.assertTrue(lines[0].startswith("PR reviews (open, 2 tabs)"))
        self.assertTrue(lines[1].startswith("  Fix login — example.com  [t1]"), lines[1])
        self.assertTrue(lines[2].startswith("    Diff — example.com  [t2]"), lines[2])

        found = self.cli("search", "login", "tests", "--limit", "5")
        self.assertEqual(found.returncode, 0, found.stderr)
        self.assertIn("PR reviews › Fix login", found.stdout)
        search = [r for r in firefox.requests if r["request"]["method"] == "tab.search"][-1]["request"]
        self.assertEqual(search["params"], {"query": "login tests", "limit": 5})
        self.assertEqual(json.loads(self.cli("search", "flights", "--json").stdout)["tabs"][0]["tab"]["id"], "t5")

        missing = self.cli("context", "Nope")
        self.assertEqual(missing.returncode, 1)
        self.assertIn("No such context", missing.stderr)

    def test_a_tab_whose_page_failed_to_load_says_so(self):
        firefox = self.firefox()
        self.paired(firefox)
        login, diff = firefox.contexts[0]["tabs"]
        login["failed"] = True
        diff["failed"] = False
        lines = self.cli("context", "PR reviews").stdout.splitlines()
        self.assertEqual(lines[1], "  Fix login — example.com  [t1] (active) (couldn't load)")
        self.assertNotIn("load)", lines[2])
        self.assertIn("(couldn't load)", self.cli("search", "fix").stdout)
        tabs = json.loads(self.cli("context", "PR reviews", "--json").stdout)["tabs"]
        self.assertEqual([tab.get("failed") for tab in tabs], [True, False])

    def test_a_pinned_tab_says_so(self):
        firefox = self.firefox()
        self.paired(firefox)
        login, diff = firefox.contexts[0]["tabs"]
        login["pinned"] = True
        diff["pinned"] = False
        lines = self.cli("context", "PR reviews").stdout.splitlines()
        self.assertEqual(lines[1], "  Fix login — example.com  [t1] (active) (pinned)")
        self.assertNotIn("pinned", lines[2])

    def test_focus_and_open(self):
        firefox = self.firefox()
        self.paired(firefox)
        focus = self.cli("focus", "c9", "t2")
        self.assertEqual(focus.returncode, 0, focus.stderr)
        self.assertIn("Switched to “PR reviews”", focus.stdout)
        opened = self.cli("open", "Trip")
        self.assertIn("(opened it first)", opened.stdout)

    def test_raw_call_and_usage_errors(self):
        firefox = self.firefox()
        self.paired(firefox)
        result = self.cli("call", "system.describe")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["result"]["protocol"], 3)
        self.assertNotIn("auth", firefox.requests[-1]["request"])
        result = self.cli("call", "context.get", '{"context": ""}')
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout)["error"]["code"], "invalid_params")
        result = self.cli("call", "tab.close")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout)["error"]["code"], "unknown_method")
        for args in (["bogus"], ["search"], ["context"], ["contexts", "--nope"], ["wait", "not-an-id"]):
            self.assertEqual(self.cli(*args).returncode, 2, args)


class ActionCommandTests(BridgeTestCase):
    def test_auto_approved_changes_run_at_once(self):
        firefox = self.firefox()
        firefox.auto_approve = True
        self.paired(firefox)
        plan = self.write_plan([{"type": "close", "context": "PR reviews", "tabIds": ["t2"]}])
        result = self.cli("apply", plan, "--reason", "Close the diff")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "Done. Closed 1 tab in “PR reviews” (auto-approved).")
        params = firefox.requests[-1]["request"]["params"]
        self.assertRegex(params["idempotencyKey"], r"^[0-9a-f]{32}$")
        self.assertEqual((params["reason"], params["wait"]), ("Close the diff", "none"))

    def test_pending_changes_exit_4_and_wait_picks_up_the_approval(self):
        firefox = self.firefox()
        self.paired(firefox)
        plan = self.write_plan({"operations": [{"type": "note", "context": "c9", "tabId": "t1", "note": "hi"}]})
        result = self.cli("apply", plan)
        self.assertEqual(result.returncode, 4, result.stderr)
        action = next(iter(firefox.actions.values()))
        self.assertIn(f"Not applied yet. Approve code {action.code} in Firefox", result.stdout)
        self.assertIn(f"context-tree wait {action.id}", result.stdout)
        status = self.cli("action", action.id, "--json")
        self.assertEqual(json.loads(status.stdout)["state"], "pending")
        waiting = self.cli_async("wait", action.id, "--wait", "5")
        firefox.wait_for_progress()
        firefox.approve_action(action.id)
        result = waiting.result()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Done. Set the note on 1 tab in “PR reviews”.", result.stdout)
        self.assertIn(f"compare code {action.code}", result.stderr)
        self.assertEqual(firefox.requests[2]["request"]["params"]["waitMs"], 5000)

    def test_apply_with_wait_shows_the_code_from_the_progress_line_and_finishes(self):
        firefox = self.firefox()
        self.paired(firefox)
        plan = self.write_plan([{"type": "close", "context": "c9", "all": True}])
        cli = self.cli_async("apply", plan, "--wait", "5")
        firefox.wait_for_progress()
        action = firefox.approve_action()
        result = cli.result()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"Waiting for approval in Firefox: compare code {action.code}", result.stderr)
        self.assertIn("Done. Closed 2 tabs", result.stdout)
        params = firefox.requests[-1]["request"]["params"]
        self.assertEqual((params["wait"], params["waitMs"], params["onDisconnect"]), ("approval", 5000, "cancel"))

    def test_stopping_a_waiting_apply_cancels_the_batch(self):
        firefox = self.firefox()
        self.paired(firefox)
        plan = self.write_plan([{"type": "close", "context": "c9", "all": True}])
        # A shell starts background jobs with SIGINT ignored, and so would the command be. With a handler here, the
        # command starts with the default action, as in a terminal.
        previous = signal.signal(signal.SIGINT, signal.default_int_handler)
        self.addCleanup(signal.signal, signal.SIGINT, previous)
        process = subprocess.Popen(
            [str(BIN), "apply", plan, "--wait", "30"],
            env=bridge_env(self.root),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        self.addCleanup(process.wait)
        firefox.wait_for_request()
        time.sleep(0.2)
        process.send_signal(signal.SIGINT)
        firefox.wait_for_cancel()
        action = next(iter(firefox.actions.values()))
        self.assertTrue(action.done.wait(WAIT))
        self.assertEqual(action.state, "cancelled")
        for stream in (process.stdout, process.stderr):
            assert stream
            stream.close()

    def test_cancel_and_read_only_clients(self):
        firefox = self.firefox()
        self.paired(firefox)
        self.cli("apply", self.write_plan([{"type": "close", "context": "c9", "all": True}]))
        action = next(iter(firefox.actions.values()))
        result = self.cli("cancel", action.id)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("was cancelled", result.stdout)
        self.assertEqual(self.cli("action").returncode, 1)
        self.paired(firefox, "reader", write=False)
        result = self.cli(
            "apply", self.write_plan([{"type": "close", "context": "c9", "all": True}]), "--client", "reader"
        )
        self.assertEqual(result.returncode, 5)
        self.assertIn("may only read", result.stderr)

    def test_operations_from_stdin_and_bad_files(self):
        firefox = self.firefox()
        firefox.auto_approve = True
        self.paired(firefox)
        ops = json.dumps([{"type": "reparent", "context": "c9", "tabId": "t2", "parentId": None}])
        result = self.cli("apply", "-", stdin=ops)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.cli("apply", str(self.root / "missing.json")).returncode, 1)
        result = self.cli("apply", self.write_plan([{"type": "open"}]))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(len(firefox.actions), 1, "the fake extension rejects invalid params")


class SetupTests(BridgeTestCase):
    def manifest_path(self):
        home = self.root / "home"
        folder = "Library/Application Support/Mozilla/NativeMessagingHosts"
        if not sys.platform.startswith("darwin"):
            folder = ".mozilla/native-messaging-hosts"
        return home / folder / "context_tree.json"

    def test_setup_registers_this_binary_and_firefox_can_start_it(self):
        leftovers = self.root / "home/.context-tree"
        leftovers.mkdir(mode=0o700)
        for name in ("launch", "bridge.py", "review.token", f"action-{'b' * 32}.token"):
            (leftovers / name).write_text("old")
        result = self.cli("setup", "--no-pair")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Removed 4 files left by the Python bridge", result.stdout)
        self.assertIn("run `context-tree setup` to pair", result.stdout)
        self.assertEqual(sorted(p.name for p in leftovers.iterdir()), [])
        manifest = json.loads(self.manifest_path().read_text())
        self.assertEqual(manifest["name"], "context_tree")
        self.assertEqual(manifest["type"], "stdio")
        self.assertEqual(manifest["allowed_extensions"], [EXTENSION])
        self.assertEqual(manifest["path"], str(BIN.resolve()))

        launched = subprocess.Popen(
            [manifest["path"], str(self.manifest_path()), EXTENSION],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=bridge_env(self.root),
        )
        try:
            assert launched.stdout
            (length,) = FRAME.unpack(read_exact(launched.stdout, FRAME.size))
            self.assertEqual(json.loads(read_exact(launched.stdout, length))["protocols"], [3])
        finally:
            launched.kill()
            launched.wait(WAIT)
            for stream in (launched.stdin, launched.stdout, launched.stderr):
                if stream:
                    stream.close()

        result = self.cli("setup", "--remove")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.manifest_path().exists())
        for old in ("install", "uninstall"):
            self.assertEqual(self.cli(old).returncode, 2, f"{old} is gone; setup replaces it")

    def test_setup_waits_for_firefox_to_connect_then_pairs_the_command_line(self):
        setup = self.cli_async("setup")
        deadline = time.monotonic() + WAIT
        while not self.manifest_path().exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        firefox = self.firefox()
        firefox.approve_client("Command line")
        result = setup.result()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Waiting for Firefox", result.stdout)
        self.assertIn("Paired cli", result.stdout)
        again = self.cli("setup")
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("cli is already paired", again.stdout)

    def test_setup_without_waiting_says_how_to_finish_when_firefox_is_not_connected(self):
        result = self.cli("setup", "--no-wait")
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertTrue(self.manifest_path().exists())
        self.assertIn("then run `context-tree setup` again", result.stderr)

    def test_setup_and_doctor_name_the_switch_in_settings(self):
        turn_on = f"turn on {CONNECT_SWITCH}"
        doctor = self.cli("doctor").stdout
        self.assertIn(f"No host is running. Start Firefox with Context Tree, or {turn_on}.", doctor)
        reconnect = f"{turn_on} in Firefox, or reload the extension if it is on"
        self.assertIn(f"Next, {reconnect}. Then run", self.cli("setup", "--no-pair").stdout)
        self.assertIn(f"To finish, {reconnect}, then run", self.cli("setup", "--no-wait").stderr)
        waited = self.cli("setup", "--wait", "0")
        self.assertIn(f"Waiting for Firefox to connect: {reconnect}.", waited.stdout)
        for text in (
            doctor,
            self.cli("setup", "--no-pair").stdout,
            self.cli("setup", "--no-wait").stderr,
            waited.stdout,
        ):
            self.assertEqual(text.count(CONNECT_PLACE), 1, text)

    def test_pair_suggests_alfred_only_on_macos(self):
        text = self.cli("pair", "--help").stdout
        self.assertIn("Client to pair: cli", text)
        self.assertEqual("alfred" in text.lower(), sys.platform == "darwin", text)

    def copy_of_binary(self, folder: str) -> Path:
        binary = self.root / folder / "context-tree"
        binary.parent.mkdir(parents=True)
        shutil.copy2(BIN, binary)
        return binary

    def test_the_next_step_works_in_the_shell_that_ran_setup(self):
        system = "/usr/bin:/bin"
        plain = self.copy_of_binary("bin")
        spaced = self.copy_of_binary("it's my dir")
        (self.root / "linked").mkdir()
        (self.root / "linked/context-tree").symlink_to(plain)
        other = self.root / "other/context-tree"
        other.parent.mkdir()
        other.write_text("#!/bin/sh\necho a different context-tree\n")
        not_executable = self.root / "plain-file/context-tree"
        not_executable.parent.mkdir()
        not_executable.write_text("")
        other.chmod(0o755)
        for label, binary, path, expected in (
            ("off PATH", plain, system, str(plain)),
            ("on PATH", plain, f"{system}:{plain.parent}", "context-tree"),
            ("linked from PATH", plain, f"{plain.parent.parent / 'linked'}:{system}", "context-tree"),
            ("another one first", plain, f"{other.parent}:{plain.parent}:{system}", str(plain)),
            ("another one later", plain, f"{plain.parent}:{other.parent}:{system}", "context-tree"),
            ("a file that cannot run first", plain, f"{not_executable.parent}:{plain.parent}:{system}", "context-tree"),
            ("spaces and a quote, off PATH", spaced, system, f"'{self.root}/it'\\''s my dir/context-tree'"),
            ("spaces and a quote, on PATH", spaced, f"{spaced.parent}:{system}", "context-tree"),
        ):
            with self.subTest(label):
                env = bridge_env(self.root, PATH=path)
                run = [str(binary), "setup", "--no-pair"]
                first = subprocess.run(run, capture_output=True, text=True, env=env, timeout=WAIT)
                self.assertEqual(first.returncode, 0, first.stderr)
                self.assertIn(f"Then run `{expected} setup` to pair", first.stdout)
                command = first.stdout.split("Then run `")[1].split("`")[0]
                shell = ["sh", "-c", f"{command} --no-wait"]
                then = subprocess.run(shell, capture_output=True, text=True, env=env, timeout=WAIT)
                self.assertEqual(then.returncode, 3, then.stdout + then.stderr)
                started = then.stdout.split("Firefox will start ")[1].splitlines()[0]
                self.assertTrue(binary.samefile(started), started)
                self.assertIn(f"then run `{expected} setup` again", then.stderr)

    def test_hints_after_setup_name_the_full_path_too(self):
        binary = self.copy_of_binary("bin")
        env = bridge_env(self.root, PATH="/usr/bin:/bin")

        def run(*args: str) -> subprocess.CompletedProcess[str]:
            return subprocess.run([str(binary), *args], capture_output=True, text=True, env=env, timeout=WAIT)

        self.assertIn(f"Run `{binary} setup`.", run("doctor").stdout)
        self.assertIn(f"run `{binary} doctor`", run("status").stderr)
        self.firefox()
        self.assertIn(f"Run `{binary} pair --write --no-wait`", run("doctor").stdout)
        self.assertIn(f"Run `{binary} status`", run("pair", "--wait", "0").stderr)

    def test_setup_refuses_to_replace_another_program(self):
        self.manifest_path().parent.mkdir(parents=True)
        self.manifest_path().write_text(json.dumps({"name": "context_tree", "path": "/usr/bin/other"}))
        result = self.cli("setup")
        self.assertEqual(result.returncode, 1)
        self.assertIn("different program", result.stderr)

    def test_doctor_checks_manifest_host_extension_and_pairing(self):
        self.cli("setup", "--no-pair")
        down = self.cli("doctor")
        self.assertEqual(down.returncode, 1)
        self.assertIn("No host is running", down.stdout)
        firefox = self.firefox()
        unpaired = self.cli("doctor", "--json")
        report = json.loads(unpaired.stdout)
        levels = {check["check"]: check["level"] for check in report["checks"]}
        self.assertEqual(unpaired.returncode, 0, unpaired.stdout)
        self.assertEqual(levels, {"manifest": "ok", "host": "ok", "extension": "ok", "pairing": "warn"})
        firefox.store_token("cli", "b" * 64)
        forgotten = self.cli("doctor")
        self.assertIn(
            "warn Firefox no longer accepts client cli's token: it was revoked, or its pairing was rejected or "
            "expired. Run `context-tree pair --write --no-wait` for a code",
            forgotten.stdout,
        )
        self.assertNotIn("..", forgotten.stdout)
        self.paired(firefox)
        paired = self.cli("doctor")
        self.assertIn("Context Tree 1.4.0 in Firefox speaks protocol 3", paired.stdout)
        self.assertIn("Client cli is paired", paired.stdout)

    def test_doctor_tells_a_timeout_from_an_outdated_extension(self):
        self.cli("setup", "--no-pair")
        for args, name in (([], "Firefox"), ([CHROME_ORIGIN], "a Chromium-based browser")):
            with self.subTest(name):
                host = self.firefox(*args, env=bridge_env(self.root, CONTEXT_TREE_TIMEOUT_MS="1000"))
                host.store_token("cli", TOKEN)
                host.handler = lambda ticket, req: None
                silent = self.cli("doctor")
                self.assertEqual(silent.returncode, 1, silent.stdout)
                self.assertIn(
                    f"did not answer within 1 seconds. Reload the extension in {name}, or restart that browser.",
                    silent.stdout,
                )
                self.assertNotIn("pdate", silent.stdout)
                self.assertNotIn("pair", silent.stdout, "pairing again cannot help")
                self.assertEqual(len(host.requests), 1, "it waits only once")

                def outdated(ticket: str, req: JSONObject, host: FakeFirefox = host) -> None:
                    error = {"code": "unknown_method", "message": "Unknown method.", "retryable": False}
                    host.respond(ticket, {"id": req["id"], "ok": False, "error": error})

                host.handler = outdated
                old = self.cli("doctor").stdout
                self.assertIn(f"system.describe failed: Unknown method. Update the extension in {name}.", old)
                self.assertNotIn("Reload", old)

                def broken(ticket: str, req: JSONObject, host: FakeFirefox = host) -> None:
                    error = {"code": "internal", "message": "Something broke.", "retryable": False}
                    host.respond(ticket, {"id": req["id"], "ok": False, "error": error})

                host.handler = broken
                failed = self.cli("doctor").stdout
                self.assertIn(f"system.describe failed: Something broke. Reload the extension in {name}, or", failed)
                self.assertNotIn("Update", failed)
                host.close()


class ChromeSetupTests(BridgeTestCase):
    """`--browser`, and what the commands say when a browser other than Firefox runs the host."""

    FOLDERS: ClassVar = (
        {
            "chrome": "Library/Application Support/Google/Chrome",
            "chromium": "Library/Application Support/Chromium",
        }
        if sys.platform == "darwin"
        else {"chrome": ".config/google-chrome", "chromium": ".config/chromium"}
    )
    NAMES: ClassVar = {"chrome": "Google Chrome", "chromium": "Chromium"}

    def manifest(self, browser: str) -> Path:
        return self.root / "home" / self.FOLDERS[browser] / "NativeMessagingHosts/context_tree.json"

    def manifests(self) -> list[Path]:
        return sorted((self.root / "home").rglob("context_tree.json"))

    def running(self, browser: str) -> FakeFirefox:
        """A host whose parent process is the browser's executable, as when that browser starts it."""
        app = {"chrome": "opt/google/chrome/chrome", "chromium": "usr/lib/chromium/chromium"}[browser]
        if sys.platform == "darwin":
            app = f"Applications/{self.NAMES[browser]}.app/Contents/MacOS/{self.NAMES[browser]}"
        host = self.firefox(CHROME_ORIGIN)
        # The tests cannot run a browser, so they put its path where the host puts its parent's.
        status = json.loads((self.root / "api.status").read_text())
        status["browser"] = f"/{app}"
        status.pop("browserName")
        (self.root / "api.status").write_text(json.dumps(status))
        return host

    def test_setup_registers_only_the_browser_it_is_told(self):
        for browser, name in self.NAMES.items():
            with self.subTest(browser):
                result = self.cli("setup", "--browser", browser, "--no-pair")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.manifests(), [self.manifest(browser)])
                self.assertEqual(
                    json.loads(self.manifest(browser).read_text()),
                    {
                        "name": "context_tree",
                        "description": "Context Tree local socket host",
                        "path": str(BIN.resolve()),
                        "type": "stdio",
                        "allowed_origins": [CHROME_ORIGIN],
                    },
                )
                self.assertIn(f"{name} will start {BIN.resolve()}", result.stdout)
                self.assertIn(f"Next, turn on {CONNECT_SWITCH} in {name}, or reload the extension", result.stdout)
                self.assertIn(f"Then run `context-tree setup --browser {browser}` to pair", result.stdout)
                self.assertNotIn("Firefox", result.stdout)
                self.assertEqual(self.manifest(browser).parent.stat().st_mode & 0o077, 0, "as Chrome creates it")

                removed = self.cli("setup", "--browser", browser, "--remove")
                self.assertEqual(removed.returncode, 0, removed.stderr)
                self.assertEqual(self.manifests(), [])
        self.assertEqual(self.cli("setup", "--browser", "netscape").returncode, 2)

    def test_each_browser_keeps_its_own_registration(self):
        for args in ([], ["--browser", "chrome"], ["--browser", "chromium"]):
            self.assertEqual(self.cli("setup", *args, "--no-pair").returncode, 0)
        firefox = [path for path in self.manifests() if "ozilla" in str(path)]
        self.assertEqual(len(self.manifests()), 3)
        self.cli("setup", "--remove")
        self.assertEqual(self.manifests(), sorted([self.manifest("chrome"), self.manifest("chromium")]))
        self.assertEqual(len(firefox), 1)

    def test_setup_for_chrome_leaves_what_firefox_may_still_start(self):
        launcher = self.root / "home/.context-tree/launch"
        launcher.parent.mkdir(mode=0o700)
        launcher.write_text("the Python bridge")
        self.cli("setup", "--browser", "chrome", "--no-pair")
        self.assertTrue(launcher.exists(), "Firefox's old registration starts it")

    def test_setup_repairs_an_outdated_registration_but_not_another_program(self):
        manifest = self.manifest("chrome")
        manifest.parent.mkdir(parents=True)
        manifest.write_text(json.dumps({"name": "context_tree", "path": "/old/context-tree"}))
        repaired = self.cli("setup", "--browser", "chrome", "--no-pair")
        self.assertIn("Replaced an outdated registration", repaired.stdout)
        manifest.write_text(json.dumps({"name": "context_tree", "path": "/usr/bin/other"}))
        for args in (["--no-pair"], ["--remove"]):
            refused = self.cli("setup", "--browser", "chrome", *args)
            self.assertEqual(refused.returncode, 1)
            self.assertIn("different program", refused.stderr)
        self.assertIn("/usr/bin/other", manifest.read_text())

    @unittest.skipIf(sys.platform == "darwin", "macOS has one place for application data")
    def test_the_folder_follows_the_variables_chrome_reads_on_linux(self):
        for variables, base in (
            ({"XDG_CONFIG_HOME": "xdg"}, "xdg"),
            ({"XDG_CONFIG_HOME": "xdg2", "CHROME_CONFIG_HOME": "own"}, "own"),
        ):
            env = bridge_env(self.root, **{name: str(self.root / folder) for name, folder in variables.items()})
            result = self.cli("setup", "--browser", "chromium", "--no-pair", env=env)
            self.assertEqual(result.returncode, 0, result.stderr)
            manifest = self.root / base / "chromium/NativeMessagingHosts/context_tree.json"
            self.assertTrue(manifest.is_file(), result.stdout)
        self.assertEqual(self.manifests(), [])

    def test_doctor_checks_the_browser_it_is_told(self):
        self.cli("setup", "--no-pair")
        missing = self.cli("doctor", "--browser", "chrome").stdout
        self.assertIn(f"{self.manifest('chrome')} is missing. Run `context-tree setup --browser chrome`.", missing)
        self.assertIn("No host is running. Start Google Chrome with Context Tree", missing)
        self.assertNotIn("Firefox", missing)
        self.cli("setup", "--browser", "chrome", "--no-pair")
        self.assertIn(f"starts {BIN.resolve()} for {CHROME_ORIGIN}", self.cli("doctor", "--browser", "chrome").stdout)

        value = json.loads(self.manifest("chrome").read_text())
        value["allowed_origins"] = ["chrome-extension://other/"]
        self.manifest("chrome").write_text(json.dumps(value))
        wrong = self.cli("doctor", "--browser", "chrome").stdout
        self.assertIn(f'allows ["chrome-extension://other/"], not "{CHROME_ORIGIN}"', wrong)

    def test_doctor_names_the_browser_whose_host_runs(self):
        self.cli("setup", "--no-pair")
        for browser, name in self.NAMES.items():
            self.cli("setup", "--browser", browser, "--no-pair")
            with self.subTest(browser):
                host = self.running(browser)
                fits = self.cli("doctor", "--browser", browser)
                self.assertEqual(fits.returncode, 0, fits.stdout)
                self.assertIn(f"Context Tree 1.4.0 in {name} speaks protocol 3", fits.stdout)
                self.assertIn(f"approve it in {name} (", fits.stdout)
                self.assertNotIn("Firefox", fits.stdout)

                other = self.cli("doctor")
                self.assertEqual(other.returncode, 0, "a warning, as Firefox's own setup is fine")
                self.assertIn(f"in {name} speaks protocol 3", other.stdout)
                self.assertIn(f"belongs to {name}, so Firefox cannot connect", other.stdout)
                self.assertNotIn("in Firefox", other.stdout)

                host.store_token("cli", "b" * 64)
                self.assertIn(f"{name} no longer accepts client cli's token", self.cli("doctor").stdout)
                self.assertNotIn("in Firefox", self.cli("doctor").stdout)

                token = self.paired(host)
                paired = self.cli("doctor").stdout
                self.assertIn("Client cli is paired", paired)
                self.assertIn(f"changes need approval in {name}", paired)
                self.assertNotIn("in Firefox", paired)
                host.clients[hashlib.sha256(token.encode()).hexdigest()].update(state="pending", code="1234-abcd")
                pending = self.cli("doctor").stdout
                self.assertIn(f"Client cli waits for approval in {name}: code", pending)
                self.assertNotIn("in Firefox", pending)
                host.close()

    def test_commands_name_the_browser_whose_host_runs(self):
        for browser, name in self.NAMES.items():
            with self.subTest(browser):
                host = self.running(browser)
                token = self.paired(host)
                client = host.clients[hashlib.sha256(token.encode()).hexdigest()]
                client.update(state="pending", code="1234-abcd")
                shown = [self.cli("status"), self.cli("contexts")]
                self.assertIn(f"Client cli is waiting for approval in {name}: code 1234-abcd", shown[0].stderr)
                self.assertIn(f"waits for approval in {name}: code 1234-abcd", shown[1].stderr)
                client.update(state="paired")

                plan = self.write_plan([{"type": "close", "context": "c9", "tabIds": ["t2"]}])
                shown.append(self.cli("apply", plan))
                self.assertIn(f"in {name}.", shown[-1].stdout)
                waiting = self.cli_async("apply", plan, "--wait", "5", "--reason", "Again")
                host.wait_for_progress()
                host.approve_action([*host.actions][-1])
                shown.append(waiting.result())
                self.assertIn(f"Waiting for approval in {name}: compare code", shown[-1].stderr)

                client["scopes"]["write"] = False
                shown.append(self.cli("apply", plan))
                self.assertIn(f"approve it in {name} with changes set to", shown[-1].stderr)
                host.store_token("cli", "b" * 64)
                shown.append(self.cli("status"))
                self.assertIn(f"{name} does not know client cli's token", shown[-1].stderr)
                for result in shown:
                    self.assertNotIn("Firefox", result.stdout + result.stderr)
                host.close()

    def test_doctor_for_chrome_does_not_take_firefoxs_host_for_chromes(self):
        self.cli("setup", "--browser", "chrome", "--no-pair")
        self.firefox()
        doctor = self.cli("doctor", "--browser", "chrome").stdout
        self.assertIn("belongs to Firefox, so Google Chrome cannot connect", doctor)
        self.assertIn("Context Tree 1.4.0 in Firefox speaks protocol 3", doctor)

    def test_a_browser_doctor_does_not_know_gets_no_wrong_name(self):
        self.cli("setup", "--no-pair")
        self.firefox(CHROME_ORIGIN)
        doctor = self.cli("doctor").stdout
        self.assertIn("in a Chromium-based browser speaks protocol 3", doctor)
        self.assertNotIn("in Firefox", doctor)
        # A host from before the status file had the name, started by a browser with an unknown path.
        status = json.loads((self.root / "api.status").read_text())
        status.pop("browserName")
        (self.root / "api.status").write_text(json.dumps(status))
        unnamed = self.cli("doctor").stdout
        self.assertIn("Context Tree 1.4.0 speaks protocol 3", unnamed)
        self.assertNotIn("in Firefox", unnamed)

    def test_setup_does_not_pair_with_another_browsers_host(self):
        self.firefox()
        result = self.cli("setup", "--browser", "chrome", "--no-wait")
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertIn("Google Chrome is not connected yet", result.stderr)
        self.assertIn("The running host belongs to Firefox", result.stderr)
        self.assertNotIn("Pairing code", result.stdout)

    def test_a_failed_handshake_leaves_the_status_of_the_running_host(self):
        chrome = self.running("chrome")
        self.cli("setup", "--no-pair")
        before = (self.root / "api.status").read_text()
        outdated = self.firefox(connect=False)
        outdated.hello()
        outdated.send({"type": "incompatible", "protocols": [2]})
        self.assertNotEqual(outdated.process.wait(WAIT), 0)

        self.assertEqual((self.root / "api.status").read_text(), before)
        self.assertIn("belongs to Google Chrome, so Firefox cannot connect", self.cli("doctor").stdout)
        setup = self.cli("setup", "--no-wait")
        self.assertEqual(setup.returncode, 3, setup.stdout + setup.stderr)
        self.assertIn("The running host belongs to Google Chrome", setup.stderr)
        self.assertEqual(chrome.clients, {}, "Chrome got no pairing request")

        # Once no host runs, the reason is what doctor should show.
        chrome.close()
        outdated = self.firefox(connect=False)
        outdated.hello()
        outdated.send({"type": "incompatible", "protocols": [2]})
        self.assertNotEqual(outdated.process.wait(WAIT), 0)
        self.assertIn("The last one stopped: Context Tree in Firefox speaks protocol 2", self.cli("doctor").stdout)

    def test_setup_pairs_with_chrome_once_it_connects(self):
        host = self.running("chrome")
        setup = self.cli_async("setup", "--browser", "chrome")
        host.approve_client("Command line")
        result = setup.result()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("In Google Chrome, compare this code", result.stdout)
        self.assertIn("Paired cli", result.stdout)
        self.assertNotIn("Firefox", result.stdout)

    def test_chromes_host_does_not_blame_firefox_for_an_old_extension(self):
        host = self.firefox(CHROME_ORIGIN, connect=False)
        host.hello()
        host.send({"type": "incompatible", "protocols": [2]})
        self.assertNotEqual(host.process.wait(WAIT), 0)
        doctor = self.cli("doctor", "--browser", "chrome").stdout
        self.assertIn("speaks protocol 2; this host needs protocol 3. Update the extension", doctor)
        self.assertNotIn("Firefox", doctor)
        self.assertNotIn("about:addons", doctor)


class WordingTests(BridgeTestCase):
    """The binary serves every browser, so its texts name Firefox only where they are about Firefox."""

    # The browsers' own names, the apps Alfred looks for, and the name of a button that only Firefox has.
    ABOUT_FIREFOX: ClassVar = {
        '["Firefox.app", "Firefox Developer Edition.app", "Firefox Nightly.app"]',
        'Browser::Firefox => "Firefox",',
        'In {browser}, open Context Tree Settings → Tools and agents and choose “Allow in Firefox”.",',
    }

    def test_no_help_names_firefox(self):
        top = self.cli("--help").stdout
        self.assertIn("Register with the browser, then pair", top)
        commands = re.findall(r"^  ([a-z]+)  ", top, re.MULTILINE)
        self.assertIn("setup", commands)
        for command in commands:
            for flag in ("-h", "--help"):
                result = self.cli(command, flag)
                shown = result.stdout + result.stderr
                self.assertRegex(shown, "(?i)usage:", command)
                # `setup --browser` lists its values, in lower case.
                self.assertNotIn("Firefox", shown, command)
        self.assertNotIn("Firefox", top)

    def test_no_message_in_the_source_names_firefox(self):
        naming = set()
        for file in sorted((REPO / "native-rs/src").glob("*.rs")):
            source = file.read_text().split("#[cfg(test)]\nmod tests")[0]
            for line in source.splitlines():
                text = re.sub(r"(^|\s)//.*", "", line)
                # The variants of the two enums, unless the line has the name in a text too.
                if re.search(r"\bFirefox\b", re.sub(r"\b(Browser|Launch)::Firefox\b|^\s*Firefox,$", "", text)):
                    naming.add(text.strip())
        self.assertEqual(naming, self.ABOUT_FIREFOX)


class SchemaHonestyTests(unittest.TestCase):
    def test_the_fake_rejects_replies_the_schema_does_not_allow(self):
        with self.assertRaises(AssertionError):
            check("#/$defs/ActionResult", {"actionId": "x", "state": "pending", "executed": False})
        check("#/$defs/Request", json.loads(request("context.list", auth=TOKEN)))


if __name__ == "__main__":
    os.environ.setdefault("PYTHONUNBUFFERED", "1")
    unittest.main()
