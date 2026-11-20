import argparse
import fcntl
import json
import os
from pathlib import Path
import queue
import secrets
import shlex
import shutil
import socket
import socketserver
import stat
import struct
import sys
import threading
import time

EXTENSION = "context-tree@local.invalid"
HOST = "context_tree"
ROOT = Path.home() / ".context-tree"
SOCKET = Path(os.environ.get("CONTEXT_TREE_SOCKET", ROOT / "api.sock"))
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
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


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


class UnixServer(socketserver.UnixStreamServer):
    def __init__(self, path, messages):
        self.messages = messages
        super().__init__(str(path), RequestHandler)


class RequestHandler(socketserver.StreamRequestHandler):
    timeout = TIMEOUT

    def handle(self):
        try:
            request = read_line(self.rfile)
            if not isinstance(request, dict):
                raise ValueError("Expected a JSON object")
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
        if SOCKET.exists():
            if not SOCKET.is_socket():
                raise ValueError("Socket path already exists and is not a socket")
            SOCKET.unlink()
        messages = queue.Queue()
        with UnixServer(SOCKET, messages) as server:
            SOCKET.chmod(0o600)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            try:
                send_native({"type": "ready"})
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


def request_api(method, params):
    request = json_bytes({"v": 1, "method": method, "params": params})
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(TIMEOUT + 2)
        try:
            client.connect(str(SOCKET))
        except (FileNotFoundError, ConnectionRefusedError):
            raise ValueError("CLI host is unavailable. Load Context Tree in Firefox and click Connect CLI for details.") from None
        client.sendall(request + b"\n")
        with client.makefile("rb") as response:
            return read_line(response)


def call(method, params):
    result = request_api(method, params)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result.get("ok") else 1


def main():
    parser = argparse.ArgumentParser(description="Context Tree native messaging bridge")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("install", help="Register the local host with Firefox on macOS")
    commands.add_parser("host", help=argparse.SUPPRESS)
    request = commands.add_parser("call", help="Send a version 1 command")
    request.add_argument("method")
    request.add_argument("params", nargs="?", default="{}")
    args = parser.parse_args()
    if args.command == "install":
        install()
    elif args.command == "host":
        serve()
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
