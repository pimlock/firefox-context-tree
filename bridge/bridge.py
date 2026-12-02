# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""Context Tree native messaging host and command-line client (standard library only).

``install`` copies this single file to ~/.context-tree, so it must not import project modules.
"""

import argparse
import contextlib
import fcntl
import hashlib
import json
import os
import queue
import re
import secrets
import shlex
import shutil
import signal
import socket
import socketserver
import stat
import struct
import sys
import tempfile
import threading
import time
from collections.abc import Sequence
from pathlib import Path
from typing import Any, Protocol

EXTENSION = "context-tree@pimlock.github.io"
HOST = "context_tree"
ROOT = Path.home() / ".context-tree"
SOCKET = Path(os.environ.get("CONTEXT_TREE_SOCKET", ROOT / "api.sock"))
REVIEW_TOKEN = SOCKET.with_name("review.token")
REVIEW_PROTOCOL = 2
HEX_SECRET = re.compile(r"[0-9a-f]{64}")
STABLE_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
READ_ONLY_ERROR = "The socket accepts paired read-only requests and supported action requests only."
MAX_MESSAGE = 1024 * 1024
TIMEOUT = 30
FRAME = struct.Struct("=I")

JSONObject = dict[str, Any]


class ByteReader(Protocol):
    def read(self, size: int = -1, /) -> bytes: ...


class LineReader(Protocol):
    def readline(self, size: int = -1, /) -> bytes: ...


class HostUnavailableError(ValueError):
    """The local socket is missing, refused the connection, or closed without replying."""


class OversizedMessageError(ValueError):
    """A native message exceeded MAX_MESSAGE; its payload was discarded so the stream stays in sync."""


EXIT_FAILURE = 1
EXIT_UNAVAILABLE = 3
EXIT_INTERRUPTED = 130
UNAVAILABLE_HINT = (
    "Check that Firefox is running with Context Tree, then click Connect local clients "
    "in Context Tree Settings → Security → Local connection. "
    "If the host is not installed, run `uv run bridge/bridge.py install` and reload the extension."
)
_stdout_lock = threading.Lock()


def private_directory(path: Path) -> None:
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError(f"{path} must be a private directory owned by this user")


def read_line(stream: LineReader) -> Any:
    raw = stream.readline(MAX_MESSAGE + 1)
    if not raw:
        raise HostUnavailableError("The connection closed before a reply was received.")
    if not raw.endswith(b"\n") or len(raw) > MAX_MESSAGE:
        raise ValueError("Expected one JSON line of at most 1 MB")
    return json.loads(raw)


def json_bytes(value: object) -> bytes:
    # Firefox drops the native port on NaN or Infinity, which Python would otherwise emit.
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


def send_native(message: JSONObject) -> None:
    payload = json_bytes(message)
    if len(payload) > MAX_MESSAGE:
        raise ValueError("Message exceeds the Firefox message limit")
    with _stdout_lock:
        sys.stdout.buffer.write(FRAME.pack(len(payload)) + payload)
        sys.stdout.buffer.flush()


def read_exact(stream: ByteReader, size: int) -> bytes:
    """Read exactly ``size`` bytes, tolerating short reads; return fewer only at end of stream."""
    chunks = []
    remaining = size
    while remaining:
        chunk = stream.read(remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def discard(stream: ByteReader, size: int) -> None:
    while size:
        chunk = stream.read(min(size, 64 * 1024))
        if not chunk:
            raise ValueError("Incomplete Firefox message")
        size -= len(chunk)


def receive_native(stream: ByteReader) -> Any:
    """Read one length-prefixed message from Firefox, or return None at a clean end of stream."""
    header = read_exact(stream, FRAME.size)
    if not header:
        return None
    if len(header) != FRAME.size:
        raise ValueError("Incomplete Firefox message header")
    (length,) = FRAME.unpack(header)
    if length == 0:
        raise ValueError("Invalid Firefox message length")
    if length > MAX_MESSAGE:
        discard(stream, length)
        raise OversizedMessageError(f"Discarded a {length}-byte Firefox message larger than 1 MB")
    payload = read_exact(stream, length)
    if len(payload) != length:
        raise ValueError("Incomplete Firefox message")
    return json.loads(payload)


def validate_review_request(request: object) -> None:
    if not isinstance(request, dict) or request.get("v") != REVIEW_PROTOCOL:
        raise ValueError(READ_ONLY_ERROR)
    method = request.get("method")
    if not isinstance(method, str):
        raise ValueError(READ_ONLY_ERROR)
    if method == "action.prepare":
        if (
            not {"v", "method", "digest", "operations"} <= request.keys()
            or request.keys() - {"v", "method", "digest", "operations", "windowToken"}
            or not isinstance(request["digest"], str)
            or not HEX_SECRET.fullmatch(request["digest"])
            or not isinstance(request["operations"], list)
            or not 1 <= len(request["operations"]) <= 100
            or (
                "windowToken" in request
                and (not isinstance(request["windowToken"], str) or not HEX_SECRET.fullmatch(request["windowToken"]))
            )
        ):
            raise ValueError("Invalid action request.")
        return
    if method in {"action.status", "action.execute"}:
        if (
            request.keys() != {"v", "method", "id", "token"}
            or not isinstance(request["id"], str)
            or not re.fullmatch(r"[0-9a-f]{32}", request["id"])
            or not isinstance(request["token"], str)
            or not HEX_SECRET.fullmatch(request["token"])
        ):
            raise ValueError("Invalid action request.")
        return
    if method == "review.focus":
        if (
            request.keys() != {"v", "method", "token", "contextId", "tabId"}
            or not isinstance(request["token"], str)
            or not HEX_SECRET.fullmatch(request["token"])
            or not all(
                isinstance(request[key], str) and STABLE_ID.fullmatch(request[key]) for key in ("contextId", "tabId")
            )
        ):
            raise ValueError("Invalid review request.")
        return
    field = "digest" if method == "review.pair" else "token" if method == "review.tabs" else None
    if field is None:
        raise ValueError(READ_ONLY_ERROR)
    value = request.get(field)
    if request.keys() != {"v", "method", field} or not isinstance(value, str) or not HEX_SECRET.fullmatch(value):
        raise ValueError("Invalid review request.")


class UnixServer(socketserver.UnixStreamServer):
    def __init__(self, path: Path, messages: queue.Queue[JSONObject]) -> None:
        self.messages = messages
        super().__init__(str(path), RequestHandler)


class RequestHandler(socketserver.StreamRequestHandler):
    timeout = TIMEOUT

    server: UnixServer

    def handle(self) -> None:
        try:
            request = read_line(self.rfile)
            validate_review_request(request)
            ticket = secrets.token_hex(16)
            send_native({"id": ticket, "request": request})
            deadline = time.monotonic() + TIMEOUT
            while True:
                message = self.server.messages.get(timeout=max(0, deadline - time.monotonic()))
                if message.get("id") == ticket:
                    reply = {key: value for key, value in message.items() if key != "id"}
                    break
        except queue.Empty:
            reply = {"ok": False, "error": "Firefox did not respond within 30 seconds"}
        except (OSError, ValueError) as error:
            reply = {"ok": False, "error": str(error)}
        # The client may have disconnected before the reply; nothing else to do then.
        with contextlib.suppress(OSError):
            self.wfile.write(json_bytes(reply) + b"\n")


def serve() -> None:
    private_directory(SOCKET.parent)
    lock_path = SOCKET.with_suffix(".lock")
    fd = os.open(lock_path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("Another Context Tree host is already running for this socket.") from None
        send_native({"type": "hello", "protocol": REVIEW_PROTOCOL})
        if receive_native(sys.stdin.buffer) != {"type": "review-ready", "protocol": REVIEW_PROTOCOL}:
            raise ValueError("Update Context Tree in Firefox before connecting the review socket.")
        if SOCKET.exists():
            if not SOCKET.is_socket():
                raise ValueError("Socket path already exists and is not a socket")
            SOCKET.unlink()
        messages: queue.Queue[JSONObject] = queue.Queue()
        with UnixServer(SOCKET, messages) as server:
            SOCKET.chmod(0o600)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            try:
                send_native({"type": "ready", "protocol": REVIEW_PROTOCOL})
                thread.start()
                while True:
                    try:
                        message = receive_native(sys.stdin.buffer)
                    except OversizedMessageError as error:
                        # The frame was drained, so the stream is still aligned; the waiting client times out.
                        print(f"context-tree host: {error}", file=sys.stderr)
                        continue
                    if message is None:
                        break
                    if isinstance(message, dict):
                        messages.put(message)
            finally:
                SOCKET.unlink(missing_ok=True)


def install() -> None:
    if sys.platform != "darwin":
        raise ValueError("The installer currently supports Firefox on macOS")
    private_directory(ROOT)
    installed = ROOT / "bridge.py"
    launcher = ROOT / "launch"
    interpreter = Path(sys.executable).resolve(strict=True)
    directory = Path.home() / "Library" / "Application Support" / "Mozilla" / "NativeMessagingHosts"
    directory.mkdir(parents=True, exist_ok=True)
    manifest = directory / f"{HOST}.json"
    value = {
        "name": HOST,
        "description": "Local Context Tree socket",
        "path": str(launcher),
        "type": "stdio",
        "allowed_extensions": [EXTENSION],
    }
    if manifest.exists() and json.loads(manifest.read_bytes()) != value:
        raise ValueError(f"{manifest} is in use by a different host")
    source = Path(__file__).resolve()
    if source != installed:
        shutil.copyfile(source, installed)
    launcher.write_text(f"#!/bin/sh\nexec {shlex.quote(str(interpreter))} {shlex.quote(str(installed))} host\n")
    launcher.chmod(0o700)
    manifest.write_text(json.dumps(value, indent=2) + "\n")
    print(f"Registered {manifest}")


def request_review(envelope: JSONObject) -> JSONObject:
    validate_review_request(envelope)
    request = json_bytes(envelope)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(TIMEOUT + 2)
        try:
            client.connect(str(SOCKET))
        except (FileNotFoundError, ConnectionRefusedError):
            raise HostUnavailableError(f"Context Tree socket is unavailable at {SOCKET}. {UNAVAILABLE_HINT}") from None
        try:
            client.sendall(request + b"\n")
            with client.makefile("rb") as response:
                reply = read_line(response)
        except TimeoutError:
            raise HostUnavailableError(
                "Timed out waiting for the Context Tree host. Check that Firefox is responsive."
            ) from None
        except (BrokenPipeError, ConnectionResetError):
            raise HostUnavailableError(f"The Context Tree host closed the connection. {UNAVAILABLE_HINT}") from None
    if not isinstance(reply, dict) or not isinstance(reply.get("ok"), bool):
        raise ValueError("Unexpected reply from the Context Tree host.")
    return reply


def reply_result(reply: JSONObject) -> JSONObject:
    """Return the ``result`` object of a successful reply, or raise with Firefox's error message."""
    if not reply.get("ok"):
        raise ValueError(str(reply.get("error") or "Firefox rejected the request."))
    result = reply.get("result")
    if not isinstance(result, dict):
        raise ValueError("Unexpected reply from the Context Tree host.")
    return result


def request_api(method: str, params: JSONObject) -> JSONObject:
    return {"ok": False, "error": READ_ONLY_ERROR}


def pair_review() -> None:
    private_directory(SOCKET.parent)
    token = secrets.token_hex(32)
    digest = hashlib.sha256(token.encode("ascii")).hexdigest()
    fd, path = tempfile.mkstemp(prefix="review-pair-", dir=SOCKET.parent)
    temporary = Path(path)
    try:
        with os.fdopen(fd, "w", encoding="ascii") as output:
            output.write(token + "\n")
        result = request_review({"v": REVIEW_PROTOCOL, "method": "review.pair", "digest": digest})
        if not result.get("ok"):
            raise ValueError(str(result.get("error") or "Firefox rejected the pairing request."))
        os.replace(temporary, REVIEW_TOKEN)
    finally:
        temporary.unlink(missing_ok=True)
    code = "-".join(digest[i : i + 4] for i in range(0, 16, 4))
    print(f"Pairing code: {code}")
    print("In Firefox, open Context Tree Settings and compare the code before approving access.")


def load_review_token(path: Path | None = None) -> str:
    try:
        fd = os.open(path or REVIEW_TOKEN, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        if path is not None:
            raise ValueError("Action credential not found. Propose a request first.") from None
        raise ValueError("Run pair-review and approve access in Firefox settings.") from None
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("The credential must be an owner-only regular file.")
        token = stream.read(66).decode("ascii").removesuffix("\n")
    if not HEX_SECRET.fullmatch(token):
        raise ValueError("Invalid credential. Request access again in Firefox settings.")
    return token


def action_credential_path(request_id: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{32}", request_id):
        raise ValueError("Invalid action request ID.")
    return SOCKET.with_name(f"action-{request_id}.token")


def load_plan(plan_path: str | Path) -> list[Any]:
    try:
        operations = json.loads(Path(plan_path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ValueError(f"Plan file not found: {plan_path}") from None
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f"Plan file {plan_path} is not valid JSON: {error}") from None
    if not isinstance(operations, list) or not 1 <= len(operations) <= 100:
        raise ValueError("The plan must be a JSON array of 1 to 100 operations.")
    return operations


def propose_actions(plan_path: str | Path) -> int:
    operations = load_plan(plan_path)
    private_directory(SOCKET.parent)
    token = secrets.token_hex(32)
    fd, temporary_path = tempfile.mkstemp(prefix="action-pending-", dir=SOCKET.parent)
    temporary = Path(temporary_path)
    try:
        with os.fdopen(fd, "w", encoding="ascii") as output:
            output.write(token + "\n")
        envelope = {
            "v": REVIEW_PROTOCOL,
            "method": "action.prepare",
            "digest": hashlib.sha256(token.encode("ascii")).hexdigest(),
            "operations": operations,
        }
        window_path = SOCKET.with_name("action-window.token")
        if window_path.exists() or window_path.is_symlink():
            envelope["windowToken"] = load_review_token(window_path)
        result = request_review(envelope)
        proposal = reply_result(result)
        request_id = proposal.get("id")
        if not isinstance(request_id, str):
            raise ValueError("Unexpected reply from the Context Tree host.")
        os.replace(temporary, action_credential_path(request_id))
    finally:
        temporary.unlink(missing_ok=True)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    if proposal.get("state") == "approved":
        if proposal.get("approvalMode") == "unrestricted":
            print("Approval prompts are disabled. Execute this request before it expires.", file=sys.stderr)
        else:
            print("Approved by the active five-minute window. Execute this request before it expires.", file=sys.stderr)
    else:
        print(
            "In Context Tree Settings, compare the code and inspect the exact changes before approving.",
            file=sys.stderr,
        )
    return 0


def run_action_command(method: str, request_id: str) -> int:
    path = action_credential_path(request_id)
    token = load_review_token(path)
    result = request_review({"v": REVIEW_PROTOCOL, "method": method, "id": request_id, "token": token})
    print(json.dumps(result, indent=2, ensure_ascii=False))
    receipt = result.get("result") if result.get("ok") else None
    if not isinstance(receipt, dict):
        return EXIT_FAILURE
    window = receipt.get("approvalWindow")
    if isinstance(window, dict) and window.get("scope") != "all-clients":
        try:
            private_directory(SOCKET.parent)
            fd, temporary_path = tempfile.mkstemp(prefix="action-window-", dir=SOCKET.parent)
            temporary = Path(temporary_path)
            try:
                with os.fdopen(fd, "w", encoding="ascii") as output:
                    output.write(token + "\n")
                os.replace(temporary, SOCKET.with_name("action-window.token"))
            finally:
                temporary.unlink(missing_ok=True)
        except (OSError, ValueError) as error:
            print(
                f"Receipt received, but the automatic approval credential could not be cached: {error}", file=sys.stderr
            )
    return EXIT_FAILURE if receipt.get("state") in {"failed", "interrupted", "expired", "rejected"} else 0


def review() -> int:
    result = request_review({"v": REVIEW_PROTOCOL, "method": "review.tabs", "token": load_review_token()})
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result.get("ok") else EXIT_FAILURE


def call(method: str, params: JSONObject) -> int:
    result = request_api(method, params)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result.get("ok") else 1


EPILOG = """\
exit status:
  0    success
  1    the request failed or Firefox rejected it
  2    invalid command-line usage
  3    Firefox or the Context Tree host is not connected
  130  interrupted

examples:
  uv run bridge/bridge.py install
  uv run bridge/bridge.py pair-review
  uv run bridge/bridge.py review
  uv run bridge/bridge.py propose plan.json
  uv run bridge/bridge.py execute REQUEST_ID
"""


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="bridge.py",
        description="Context Tree native messaging host and command-line client.",
        epilog=EPILOG,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")
    commands.add_parser("install", help="Register the native messaging host with Firefox (macOS)")
    commands.add_parser("host")  # Started by Firefox; no help keeps it out of the listing.
    commands.add_parser("pair-review", help="Pair this client for read-only access; approve the code in Firefox")
    commands.add_parser("review", help="Print open web tabs in the approved named contexts as JSON")
    proposal = commands.add_parser("propose", help="Request one-time Firefox approval for an exact JSON action batch")
    proposal.add_argument("plan", help="path to a JSON array of 1 to 100 operations")
    for command, summary in (
        ("action-status", "Print the receipt of a proposed action batch"),
        ("execute", "Execute an approved action batch once and print its receipt"),
    ):
        action = commands.add_parser(command, help=summary)
        action.add_argument("request_id", metavar="REQUEST_ID", help="32-character ID printed by propose")
    request = commands.add_parser("call")  # Legacy unrestricted API; always rejected.
    request.add_argument("method")
    request.add_argument("params", nargs="?", default="{}")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "install":
        install()
    elif args.command == "host":
        signal.signal(signal.SIGTERM, _exit_on_signal)
        serve()
    elif args.command == "pair-review":
        pair_review()
    elif args.command == "review":
        return review()
    elif args.command == "propose":
        return propose_actions(args.plan)
    elif args.command in {"action-status", "execute"}:
        method = "action.status" if args.command == "action-status" else "action.execute"
        return run_action_command(method, args.request_id)
    else:
        try:
            params = json.loads(args.params)
        except json.JSONDecodeError as error:
            raise ValueError(f"Parameters must be a JSON object: {error}") from None
        if not isinstance(params, dict):
            raise ValueError("Parameters must be a JSON object")
        return call(args.method, params)
    return 0


def _exit_on_signal(signum: int, frame: object) -> None:
    # Raising SystemExit runs the finally blocks in serve(), which remove the socket.
    raise SystemExit(0)


def run(argv: Sequence[str] | None = None) -> int:
    """Run the CLI and translate expected failures into a message and exit status."""
    try:
        return main(argv)
    except HostUnavailableError as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_UNAVAILABLE
    except (OSError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_FAILURE
    except KeyboardInterrupt:
        return EXIT_INTERRUPTED


if __name__ == "__main__":
    raise SystemExit(run())
