import contextlib
import fcntl
import io
import json
import os
import socket
import sys
import tempfile
import threading
import unittest
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import bridge
from bridge import (
    FRAME,
    MAX_MESSAGE,
    HostUnavailableError,
    OversizedMessageError,
    RequestHandler,
    read_line,
    receive_native,
    send_native,
)


def frame(payload: bytes) -> bytes:
    return FRAME.pack(len(payload)) + payload


def message(value: object) -> bytes:
    return frame(json.dumps(value).encode())


class Trickle(io.RawIOBase):
    """A raw stream that returns at most ``step`` bytes per read, like a pipe under load."""

    def __init__(self, data: bytes, step: int = 1) -> None:
        self.data = data
        self.step = step

    def readable(self) -> bool:
        return True

    def readinto(self, buffer: "memoryview | bytearray", /) -> int:  # type: ignore[override]
        size = min(len(buffer), self.step)
        chunk, self.data = self.data[:size], self.data[size:]
        buffer[: len(chunk)] = chunk
        return len(chunk)


@contextlib.contextmanager
def private_root() -> Iterator[Path]:
    # AF_UNIX paths are limited to about 104 bytes on macOS, so keep the directory short.
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="ct-") as directory:
        root = Path(directory)
        root.chmod(0o700)
        yield root


class NativeFramingTests(unittest.TestCase):
    def test_round_trip_uses_native_byte_order_length_prefix(self):
        out = io.BytesIO()
        with patch.object(sys, "stdout", SimpleNamespace(buffer=out)):
            send_native({"type": "hello", "text": "naïve"})
        raw = out.getvalue()
        (length,) = FRAME.unpack(raw[: FRAME.size])
        self.assertEqual(length, len(raw) - FRAME.size)
        self.assertEqual(receive_native(io.BytesIO(raw)), {"type": "hello", "text": "naïve"})

    def test_reassembles_partial_reads(self):
        stream = Trickle(message({"id": "a"}) + message({"id": "b"}), step=3)
        self.assertEqual(receive_native(stream), {"id": "a"})
        self.assertEqual(receive_native(stream), {"id": "b"})
        self.assertIsNone(receive_native(stream))

    def test_clean_end_of_stream_returns_none(self):
        self.assertIsNone(receive_native(io.BytesIO()))

    def test_truncated_header_and_payload_are_errors(self):
        for data in (b"\x01", b"\x01\x02\x03", FRAME.pack(10) + b"{}"):
            with self.subTest(data=data), self.assertRaisesRegex(ValueError, "Incomplete Firefox message"):
                receive_native(io.BytesIO(data))

    def test_zero_length_and_invalid_json_are_errors(self):
        with self.assertRaisesRegex(ValueError, "length"):
            receive_native(io.BytesIO(FRAME.pack(0)))
        with self.assertRaises(ValueError):
            receive_native(io.BytesIO(frame(b"{not json")))

    def test_oversized_message_is_drained_and_the_stream_stays_aligned(self):
        big = frame(b"x" * (MAX_MESSAGE + 1))
        stream = io.BufferedReader(Trickle(big + message({"id": "next"}), step=4096))
        with self.assertRaises(OversizedMessageError):
            receive_native(stream)
        self.assertEqual(receive_native(stream), {"id": "next"})

    def test_truncated_oversized_message_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            receive_native(io.BytesIO(FRAME.pack(MAX_MESSAGE + 1) + b"x" * 10))

    def test_send_enforces_the_one_megabyte_host_to_extension_limit(self):
        overhead = len(bridge.json_bytes({"x": ""}))
        out = io.BytesIO()
        with patch.object(sys, "stdout", SimpleNamespace(buffer=out)):
            send_native({"x": "a" * (MAX_MESSAGE - overhead)})
            self.assertEqual(len(out.getvalue()), FRAME.size + MAX_MESSAGE)
            with self.assertRaisesRegex(ValueError, "limit"):
                send_native({"x": "a" * (MAX_MESSAGE - overhead + 1)})
        self.assertEqual(len(out.getvalue()), FRAME.size + MAX_MESSAGE)


class SocketLineTests(unittest.TestCase):
    def test_empty_reply_means_the_host_went_away(self):
        with self.assertRaises(HostUnavailableError):
            read_line(io.BytesIO())

    def test_unterminated_or_oversized_lines_are_rejected(self):
        for data in (b'{"ok":true}', b"x" * (MAX_MESSAGE + 1) + b"\n"):
            with self.subTest(size=len(data)), self.assertRaisesRegex(ValueError, "1 MB"):
                read_line(io.BytesIO(data))

    def test_handler_survives_a_client_that_disconnects_before_the_reply(self):
        class Gone(io.BytesIO):
            def write(self, data: object, /) -> int:
                raise BrokenPipeError

        handler = object.__new__(RequestHandler)
        handler.rfile = io.BytesIO(b"{}\n")
        handler.wfile = Gone()
        handler.handle()


class ClientTests(unittest.TestCase):
    def serve_once(self, path: Path, reply: bytes | None) -> threading.Thread:
        listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        listener.bind(str(path))
        listener.listen(1)

        def run() -> None:
            with listener, listener.accept()[0] as connection:
                connection.makefile("rb").readline()
                if reply is not None:
                    connection.sendall(reply)

        thread = threading.Thread(target=run, daemon=True)
        thread.start()
        return thread

    def test_missing_socket_reports_how_to_connect(self):
        with private_root() as root, patch.object(bridge, "SOCKET", root / "api.sock"):
            with self.assertRaisesRegex(HostUnavailableError, "Connect local clients") as caught:
                bridge.request_review({"v": 2, "method": "review.tabs", "token": "a" * 64})
            self.assertIn(str(root / "api.sock"), str(caught.exception))

    def test_stale_socket_file_reports_unavailable(self):
        with private_root() as root, patch.object(bridge, "SOCKET", root / "api.sock"):
            stale = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            stale.bind(str(root / "api.sock"))
            stale.close()
            with self.assertRaises(HostUnavailableError):
                bridge.request_review({"v": 2, "method": "review.tabs", "token": "a" * 64})

    def test_host_closing_without_reply_and_malformed_replies(self):
        for reply, error in ((None, HostUnavailableError), (b"[1]\n", ValueError), (b'{"result":1}\n', ValueError)):
            with self.subTest(reply=reply), private_root() as root, patch.object(bridge, "SOCKET", root / "api.sock"):
                thread = self.serve_once(root / "api.sock", reply)
                with self.assertRaises(error):
                    bridge.request_review({"v": 2, "method": "review.tabs", "token": "a" * 64})
                thread.join(5)

    def test_reply_result_requires_success_and_an_object(self):
        self.assertEqual(bridge.reply_result({"ok": True, "result": {"id": "x"}}), {"id": "x"})
        with self.assertRaisesRegex(ValueError, "denied"):
            bridge.reply_result({"ok": False, "error": "denied"})
        with self.assertRaisesRegex(ValueError, "rejected"):
            bridge.reply_result({"ok": False})
        with self.assertRaisesRegex(ValueError, "Unexpected"):
            bridge.reply_result({"ok": True, "result": []})


class FakeFirefox:
    """Drive bridge.serve() through pipes the way Firefox does over stdio."""

    def __init__(self) -> None:
        stdin_read, self.stdin_write = os.pipe()
        self.stdout_read, stdout_write = os.pipe()
        self.host_stdin = SimpleNamespace(buffer=os.fdopen(stdin_read, "rb"))
        self.host_stdout = SimpleNamespace(buffer=os.fdopen(stdout_write, "wb"))
        self.to_host = os.fdopen(self.stdin_write, "wb")
        self.from_host = os.fdopen(self.stdout_read, "rb")

    def send(self, value: object) -> None:
        self.to_host.write(message(value))
        self.to_host.flush()

    def send_raw(self, data: bytes) -> None:
        self.to_host.write(data)
        self.to_host.flush()

    def receive(self) -> object:
        return receive_native(self.from_host)

    def close(self) -> None:
        self.to_host.close()

    def close_all(self) -> None:
        for stream in (self.to_host, self.from_host, self.host_stdin.buffer, self.host_stdout.buffer):
            stream.close()


class HostLifecycleTests(unittest.TestCase):
    def start_host(self, root: Path) -> tuple[FakeFirefox, threading.Thread, list[BaseException]]:
        firefox = FakeFirefox()
        errors: list[BaseException] = []

        def run() -> None:
            try:
                bridge.serve()
            except BaseException as error:
                errors.append(error)
            finally:
                firefox.host_stdout.buffer.close()

        stack = contextlib.ExitStack()
        stack.enter_context(patch.object(bridge, "SOCKET", root / "api.sock"))
        stack.enter_context(patch.object(sys, "stdin", firefox.host_stdin))
        stack.enter_context(patch.object(sys, "stdout", firefox.host_stdout))
        self.addCleanup(stack.close)
        self.addCleanup(firefox.close_all)
        thread = threading.Thread(target=run, daemon=True)
        thread.start()
        return firefox, thread, errors

    def test_handshake_relay_oversized_reply_and_cleanup(self):
        with private_root() as root:
            firefox, thread, errors = self.start_host(root)
            self.assertEqual(firefox.receive(), {"type": "hello", "protocol": 2})
            firefox.send({"type": "review-ready", "protocol": 2})
            self.assertEqual(firefox.receive(), {"type": "ready", "protocol": 2})
            self.assertTrue((root / "api.sock").is_socket())

            replies: list[object] = []
            client = threading.Thread(
                target=lambda: replies.append(
                    bridge.request_review({"v": 2, "method": "review.tabs", "token": "a" * 64})
                )
            )
            client.start()
            forwarded = firefox.receive()
            assert isinstance(forwarded, dict)
            self.assertEqual(forwarded["request"]["method"], "review.tabs")
            # A reply above 1 MB is discarded without stopping the host.
            with contextlib.redirect_stderr(io.StringIO()) as log:
                firefox.send_raw(frame(b"x" * (MAX_MESSAGE + 1)))
                firefox.send({"id": forwarded["id"], "ok": True, "result": {"contexts": []}})
                client.join(10)
            self.assertIn("Discarded a 1048577-byte Firefox message", log.getvalue())
            self.assertEqual(replies, [{"ok": True, "result": {"contexts": []}}])

            firefox.close()
            thread.join(10)
            self.assertFalse(thread.is_alive())
            self.assertEqual(errors, [])
            self.assertFalse((root / "api.sock").exists())

    def test_rejects_an_outdated_extension_without_creating_the_socket(self):
        with private_root() as root:
            firefox, thread, errors = self.start_host(root)
            firefox.receive()
            firefox.send({"type": "review-ready", "protocol": 1})
            thread.join(10)
            self.assertRegex(str(errors[0]), "Update Context Tree")
            self.assertFalse((root / "api.sock").exists())

    def test_second_host_reports_the_running_instance(self):
        stdout = SimpleNamespace(buffer=io.BytesIO())
        with (
            private_root() as root,
            patch.object(bridge, "SOCKET", root / "api.sock"),
            patch.object(sys, "stdout", stdout),
        ):
            lock = os.open(root / "api.lock", os.O_WRONLY | os.O_CREAT, 0o600)
            try:
                fcntl.flock(lock, fcntl.LOCK_EX)
                os.write(lock, b"4242\n")
                with self.assertRaisesRegex(ValueError, r"already running \(PID 4242\)"):
                    bridge.serve()
                self.assertEqual(bridge.running_host(), "4242")
            finally:
                os.close(lock)
        # The extension learns the reason instead of a bare disconnect.
        reply = receive_native(io.BytesIO(stdout.buffer.getvalue()))
        assert isinstance(reply, dict)
        self.assertEqual(reply["type"], "error")
        self.assertIn("PID 4242", reply["error"])

    def test_running_host_records_its_pid(self):
        with private_root() as root:
            firefox, thread, _ = self.start_host(root)
            firefox.receive()
            firefox.send({"type": "review-ready", "protocol": 2})
            firefox.receive()
            self.assertEqual(bridge.running_host(), str(os.getpid()))
            firefox.close()
            thread.join(10)
            self.assertIsNone(bridge.running_host())


class InstallTests(unittest.TestCase):
    def setUp(self) -> None:
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        root = stack.enter_context(private_root())
        self.root = root / "home" / ".context-tree"
        self.manifest = root / "NativeMessagingHosts" / "context_tree.json"
        for target, value in (
            ("ROOT", self.root),
            ("SOCKET", self.root / "api.sock"),
            ("native_manifest", lambda: self.manifest),
        ):
            stack.enter_context(patch.object(bridge, target, value))
        stack.enter_context(patch.object(sys, "platform", "darwin"))

    def install(self) -> str:
        with contextlib.redirect_stdout(io.StringIO()) as out:
            bridge.install()
        return out.getvalue()

    def doctor(self) -> tuple[int, str]:
        with contextlib.redirect_stdout(io.StringIO()) as out:
            code = bridge.doctor()
        return code, out.getvalue()

    def test_install_replaces_a_registration_for_another_build(self):
        self.manifest.parent.mkdir(parents=True)
        old = {"name": "context_tree", "path": str(self.root / "launch"), "allowed_extensions": ["x@local.invalid"]}
        self.manifest.write_text(json.dumps(old))
        output = self.install()
        self.assertIn(f"Updated allowed extension: x@local.invalid → {bridge.EXTENSION}", output)
        self.assertEqual(json.loads(self.manifest.read_text())["allowed_extensions"], [bridge.EXTENSION])

    def test_install_replaces_an_unreadable_manifest(self):
        self.manifest.parent.mkdir(parents=True)
        self.manifest.write_text("{")
        self.assertIn("Replaced an outdated registration", self.install())
        self.assertEqual(json.loads(self.manifest.read_text())["path"], str(self.root / "launch"))

    def test_install_keeps_a_manifest_for_another_program(self):
        self.manifest.parent.mkdir(parents=True)
        self.manifest.write_text(json.dumps({"name": "context_tree", "path": "/opt/other/host"}))
        with self.assertRaisesRegex(ValueError, r"registers a different program \(/opt/other/host\)"):
            bridge.install()
        self.assertFalse((self.root / "launch").exists())

    def test_doctor_reports_each_problem_and_passes_after_install(self):
        code, output = self.doctor()
        self.assertEqual(code, 1)
        self.assertIn("context_tree.json is missing", output)
        self.assertIn("launch is missing", output)

        self.install()
        code, output = self.doctor()
        self.assertEqual(code, 0, output)
        self.assertIn(f"allows {bridge.EXTENSION}", output)
        self.assertIn("No host is running", output)

        value = json.loads(self.manifest.read_text())
        value["allowed_extensions"] = ["x@local.invalid"]
        self.manifest.write_text(json.dumps(value))
        (self.root / "launch").write_text("#!/bin/sh\nexec /missing/python3 /missing/bridge.py host\n")
        code, output = self.doctor()
        self.assertEqual(code, 1)
        self.assertIn("allows ['x@local.invalid'], not 'context-tree@pimlock.github.io'", output)
        self.assertIn("Python /missing/python3 no longer exists", output)


class CommandLineTests(unittest.TestCase):
    def run_cli(self, *argv: str) -> tuple[int, str]:
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(io.StringIO()):
            code = bridge.run(list(argv))
        return code, stderr.getvalue()

    def test_unavailable_host_exits_with_status_3(self):
        with private_root() as root, patch.object(bridge, "SOCKET", root / "api.sock"):
            plan = root / "plan.json"
            plan.write_text(json.dumps([{"type": "close", "context": "Work", "all": True}]))
            code, stderr = self.run_cli("propose", str(plan))
            self.assertEqual(code, bridge.EXIT_UNAVAILABLE)
            self.assertIn("error: Context Tree socket is unavailable", stderr)
            self.assertEqual([path.name for path in root.iterdir()], ["plan.json"])

    def test_invalid_plans_exit_with_status_1(self):
        with private_root() as root, patch.object(bridge, "SOCKET", root / "api.sock"):
            for name, content in (
                ("missing.json", None),
                ("bad.json", "{"),
                ("object.json", "{}"),
                ("empty.json", "[]"),
            ):
                with self.subTest(name=name):
                    if content is not None:
                        (root / name).write_text(content)
                    code, stderr = self.run_cli("propose", str(root / name))
                    self.assertEqual(code, 1)
                    self.assertRegex(stderr, "^error: (Plan file|The plan must)")

    def test_proposal_without_id_leaves_no_credential(self):
        with private_root() as root, patch.object(bridge, "SOCKET", root / "api.sock"):
            plan = root / "plan.json"
            plan.write_text(json.dumps([{"type": "close", "context": "Work", "all": True}]))
            with patch.object(bridge, "request_review", return_value={"ok": True, "result": {}}):
                code, stderr = self.run_cli("propose", str(plan))
            self.assertEqual(code, 1)
            self.assertIn("Unexpected reply", stderr)
            self.assertEqual([path.name for path in root.iterdir()], ["plan.json"])

    def test_receipt_states_map_to_exit_status(self):
        for reply, expected in (
            ({"ok": True, "result": {"state": "succeeded"}}, 0),
            ({"ok": True, "result": {"state": "failed"}}, 1),
            ({"ok": False, "error": "expired"}, 1),
            ({"ok": True, "result": None}, 1),
        ):
            with (
                self.subTest(reply=reply),
                patch.object(bridge, "load_review_token", return_value="b" * 64),
                patch.object(bridge, "request_review", return_value=reply),
            ):
                self.assertEqual(self.run_cli("action-status", "a" * 32)[0], expected)

    def test_usage_errors_exit_with_status_2_and_help_hides_internal_commands(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as caught:
            bridge.run(["execute"])
        self.assertEqual(caught.exception.code, 2)
        help_text = bridge.build_parser().format_help()
        self.assertNotIn("SUPPRESS", help_text)
        self.assertNotRegex(help_text, r"(?m)^\s+(host|call)\s")
        self.assertIn("exit status", help_text)


if __name__ == "__main__":
    unittest.main()
