import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import queue
import re
import secrets
import shlex
import shutil
import socket
import socketserver
import stat
import struct
import sys
import tempfile
import threading
import time

EXTENSION = "context-tree@pimlock.github.io"
HOST = "context_tree"
ROOT = Path.home() / ".context-tree"
SOCKET = Path(os.environ.get("CONTEXT_TREE_SOCKET", ROOT / "api.sock"))
REVIEW_TOKEN = SOCKET.with_name("review.token")
REVIEW_PROTOCOL = 2
HEX_SECRET = re.compile(r"[0-9a-f]{64}")
READ_ONLY_ERROR = "The socket accepts paired read-only requests and supported action requests only."
MAX_MESSAGE = 1024 * 1024
TIMEOUT = 30
FRAME = struct.Struct("=I")


def private_directory(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError(f"{path} must be a private directory owned by this user")


def read_line(stream):
    raw = stream.readline(MAX_MESSAGE + 1)
    if not raw.endswith(b"\n") or len(raw) > MAX_MESSAGE:
        raise ValueError("Expected one JSON line of at most 1 MB")
    return json.loads(raw)


def json_bytes(value):
    # Firefox drops the native port on NaN or Infinity, which Python would otherwise emit.
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


def send_native(message):
    payload = json_bytes(message)
    if len(payload) > MAX_MESSAGE:
        raise ValueError("Message exceeds the Firefox message limit")
    sys.stdout.buffer.write(FRAME.pack(len(payload)) + payload)
    sys.stdout.buffer.flush()


def receive_native(stream):
    header = stream.read(FRAME.size)
    if not header:
        return None
    (length,) = FRAME.unpack(header)
    if not 0 < length <= MAX_MESSAGE:
        raise ValueError("Invalid Firefox message length")
    payload = stream.read(length)
    if len(payload) != length:
        raise ValueError("Incomplete Firefox message")
    return json.loads(payload)


def validate_review_request(request):
    if not isinstance(request, dict) or request.get("v") != REVIEW_PROTOCOL:
        raise ValueError(READ_ONLY_ERROR)
    method = request.get("method")
    if not isinstance(method, str):
        raise ValueError(READ_ONLY_ERROR)
    if method == "action.prepare":
        if (not {"v", "method", "digest", "operations"} <= request.keys()
                or request.keys() - {"v", "method", "digest", "operations", "windowToken"}
                or not isinstance(request["digest"], str) or not HEX_SECRET.fullmatch(request["digest"])
                or not isinstance(request["operations"], list) or not 1 <= len(request["operations"]) <= 100
                or ("windowToken" in request and (not isinstance(request["windowToken"], str) or not HEX_SECRET.fullmatch(request["windowToken"])))):
            raise ValueError("Invalid action request.")
        return
    if method in {"action.status", "action.execute"}:
        if (request.keys() != {"v", "method", "id", "token"}
                or not isinstance(request["id"], str) or not re.fullmatch(r"[0-9a-f]{32}", request["id"])
                or not isinstance(request["token"], str) or not HEX_SECRET.fullmatch(request["token"])):
            raise ValueError("Invalid action request.")
        return
    field = "digest" if method == "review.pair" else "token" if method == "review.tabs" else None
    if field is None:
        raise ValueError(READ_ONLY_ERROR)
    value = request.get(field)
    if request.keys() != {"v", "method", field} or not isinstance(value, str) or not HEX_SECRET.fullmatch(value):
        raise ValueError("Invalid review request.")


class UnixServer(socketserver.UnixStreamServer):
    def __init__(self, path, messages):
        self.messages = messages
        super().__init__(str(path), RequestHandler)


class RequestHandler(socketserver.StreamRequestHandler):
    timeout = TIMEOUT

    def handle(self):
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
        self.wfile.write(json_bytes(reply) + b"\n")


def serve():
    private_directory(SOCKET.parent)
    lock_path = SOCKET.with_suffix(".lock")
    fd = os.open(lock_path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        send_native({"type": "hello", "protocol": REVIEW_PROTOCOL})
        if receive_native(sys.stdin.buffer) != {"type": "review-ready", "protocol": REVIEW_PROTOCOL}:
            raise ValueError("Update Context Tree in Firefox before connecting the review socket.")
        if SOCKET.exists():
            if not SOCKET.is_socket():
                raise ValueError("Socket path already exists and is not a socket")
            SOCKET.unlink()
        messages = queue.Queue()
        with UnixServer(SOCKET, messages) as server:
            SOCKET.chmod(0o600)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            try:
                send_native({"type": "ready", "protocol": REVIEW_PROTOCOL})
                thread.start()
                while (message := receive_native(sys.stdin.buffer)) is not None:
                    if isinstance(message, dict):
                        messages.put(message)
            finally:
                SOCKET.unlink(missing_ok=True)


def install():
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
    launcher.write_text(
        "#!/bin/sh\n"
        f"exec {shlex.quote(str(interpreter))} {shlex.quote(str(installed))} host\n"
    )
    launcher.chmod(0o700)
    manifest.write_text(json.dumps(value, indent=2) + "\n")
    print(f"Registered {manifest}")


def request_review(envelope):
    validate_review_request(envelope)
    request = json_bytes(envelope)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(TIMEOUT + 2)
        try:
            client.connect(str(SOCKET))
        except (FileNotFoundError, ConnectionRefusedError):
            raise ValueError("Context Tree socket is unavailable. Reload Context Tree and click Connect CLI in Firefox.") from None
        client.sendall(request + b"\n")
        with client.makefile("rb") as response:
            return read_line(response)


def request_api(method, params):
    return {"ok": False, "error": READ_ONLY_ERROR}


def pair_review():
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
            raise ValueError(result["error"])
        os.replace(temporary, REVIEW_TOKEN)
    finally:
        temporary.unlink(missing_ok=True)
    code = "-".join(digest[i:i + 4] for i in range(0, 16, 4))
    print(f"Pairing code: {code}")
    print("In Firefox, open Context Tree Settings and compare the code before approving access.")


def load_review_token(path=None):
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


def action_credential_path(request_id):
    if not re.fullmatch(r"[0-9a-f]{32}", request_id):
        raise ValueError("Invalid action request ID.")
    return SOCKET.with_name(f"action-{request_id}.token")


def propose_actions(plan_path):
    operations = json.loads(Path(plan_path).read_text())
    private_directory(SOCKET.parent)
    token = secrets.token_hex(32)
    fd, temporary_path = tempfile.mkstemp(prefix="action-pending-", dir=SOCKET.parent)
    temporary = Path(temporary_path)
    try:
        with os.fdopen(fd, "w", encoding="ascii") as output:
            output.write(token + "\n")
        envelope = {"v": REVIEW_PROTOCOL, "method": "action.prepare",
                    "digest": hashlib.sha256(token.encode("ascii")).hexdigest(), "operations": operations}
        window_path = SOCKET.with_name("action-window.token")
        if window_path.exists() or window_path.is_symlink():
            envelope["windowToken"] = load_review_token(window_path)
        result = request_review(envelope)
        if not result.get("ok"):
            raise ValueError(result["error"])
        request_id = result["result"]["id"]
        os.replace(temporary, action_credential_path(request_id))
    finally:
        temporary.unlink(missing_ok=True)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    if result["result"].get("state") == "approved":
        if result["result"].get("approvalMode") == "unrestricted":
            print("Approval prompts are disabled. Execute this request before it expires.", file=sys.stderr)
        else:
            print("Approved by the active five-minute window. Execute this request before it expires.", file=sys.stderr)
    else:
        print("In Context Tree Settings, compare the code and inspect the exact changes before approving.", file=sys.stderr)
    return 0


def run_action_command(method, request_id):
    path = action_credential_path(request_id)
    token = load_review_token(path)
    result = request_review({"v": REVIEW_PROTOCOL, "method": method, "id": request_id, "token": token})
    print(json.dumps(result, indent=2, ensure_ascii=False))
    if (result.get("ok") and result["result"].get("approvalWindow")
            and result["result"]["approvalWindow"].get("scope") != "all-clients"):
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
            print(f"Receipt received, but the automatic approval credential could not be cached: {error}", file=sys.stderr)
    return 0 if result.get("ok") and result["result"].get("state") not in {"failed", "interrupted", "expired", "rejected"} else 1


def review():
    result = request_review({"v": REVIEW_PROTOCOL, "method": "review.tabs", "token": load_review_token()})
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result.get("ok") else 1


def call(method, params):
    result = request_api(method, params)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result.get("ok") else 1


def main():
    parser = argparse.ArgumentParser(description="Context Tree native messaging bridge")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("install", help="Register the local host with Firefox on macOS")
    commands.add_parser("host", help=argparse.SUPPRESS)
    commands.add_parser("pair-review", help="Pair a CLI client for read-only access")
    commands.add_parser("review", help="Read open web tabs in approved named contexts")
    proposal = commands.add_parser("propose", help="Request one-time Firefox approval for an exact JSON action batch")
    proposal.add_argument("plan", help="Path to a JSON array of operations")
    for command in ("action-status", "execute"):
        action = commands.add_parser(command, help="Read an action receipt" if command == "action-status" else "Execute a one-time approved action batch")
        action.add_argument("request_id")
    request = commands.add_parser("call", help=argparse.SUPPRESS)
    request.add_argument("method")
    request.add_argument("params", nargs="?", default="{}")
    args = parser.parse_args()
    if args.command == "install":
        install()
    elif args.command == "host":
        serve()
    elif args.command == "pair-review":
        pair_review()
    elif args.command == "review":
        return review()
    elif args.command == "propose":
        return propose_actions(args.plan)
    elif args.command in {"action-status", "execute"}:
        return run_action_command("action.status" if args.command == "action-status" else "action.execute", args.request_id)
    else:
        params = json.loads(args.params)
        if not isinstance(params, dict):
            raise ValueError("Parameters must be a JSON object")
        return call(args.method, params)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        print(error, file=sys.stderr)
        raise SystemExit(1)
