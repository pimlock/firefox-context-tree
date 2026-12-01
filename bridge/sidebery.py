# /// script
# requires-python = ">=3.10"
# dependencies = ["lz4==4.4.5"]
# ///
"""Convert one window from a Firefox session (or a ``bw`` archive) into a Context Tree import payload."""

import argparse
import hashlib
import json
import os
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

import lz4.block

from bridge import request_api

MAGIC = b"mozLz40\0"
SIDE_BERY = "extension:{3c078156-979c-498b-8990-85f7987dd929}:data"
BUILT_IN_NAMES = {1: "Personal", 2: "Work", 3: "Banking", 4: "Shopping"}

JSONObject = dict[str, Any]


def load_json(path: Path, description: str) -> Any:
    try:
        return json.loads(path.read_bytes())
    except FileNotFoundError:
        raise ValueError(f"{description} not found: {path}") from None
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f"{description} {path} is not valid JSON: {error}") from None


def read_session(path: Path, checksum: str | None = None) -> JSONObject:
    raw = path.read_bytes()
    if checksum and hashlib.sha256(raw).hexdigest() != checksum:
        raise ValueError("The archive does not match its index checksum")
    if not raw.startswith(MAGIC):
        raise ValueError("Expected a Firefox sessionstore.jsonlz4 file")
    try:
        session = json.loads(lz4.block.decompress(raw[len(MAGIC) :]))
    except lz4.block.LZ4BlockError as error:
        raise ValueError(f"{path} is truncated or corrupt: {error}") from None
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f"{path} does not contain valid session JSON: {error}") from None
    if not isinstance(session, dict) or not isinstance(session.get("windows"), list):
        raise ValueError(f"{path} has no list of windows")
    return session


def container_specs(path: Path | None, ids: set[int]) -> list[dict[str, str]]:
    if not ids:
        return []
    if not path:
        raise ValueError("Use --containers with the source profile's containers.json")
    data = load_json(path, "Container file")
    identities = data.get("identities") if isinstance(data, dict) else None
    if not isinstance(identities, list):
        raise ValueError(f"{path} has no list of container identities")
    public = {item.get("userContextId"): item for item in identities if isinstance(item, dict) and item.get("public")}
    specs = []
    for container_id in sorted(ids):
        item = public.get(container_id)
        if not item:
            raise ValueError(f"Source container {container_id} is unavailable or private")
        name = item.get("name") or BUILT_IN_NAMES.get(container_id)
        if not name:
            raise ValueError(f"Source container {container_id} has no readable name")
        color, icon = item.get("color"), item.get("icon")
        if not isinstance(color, str) or not isinstance(icon, str):
            raise ValueError(f"Source container {container_id} is missing its color or icon")
        specs.append({"id": str(container_id), "name": name, "color": color, "icon": icon})
    return specs


def sidebery_metadata(tab: Mapping[str, Any], position: int) -> JSONObject:
    ext_data = tab.get("extData") or {}
    raw = ext_data.get(SIDE_BERY, "{}") if isinstance(ext_data, dict) else None
    try:
        meta = json.loads(raw) if isinstance(raw, str) else None
    except json.JSONDecodeError:
        meta = None
    if not isinstance(meta, dict):
        raise ValueError(f"Tab {position} has invalid Sidebery metadata")
    return meta


def current_entry(tab: Mapping[str, Any]) -> JSONObject:
    """Return the history entry Firefox shows for ``tab`` (``index`` is one-based)."""
    entries = tab.get("entries")
    if not isinstance(entries, list):
        entries = []
    index = tab.get("index")
    if type(index) is not int:
        index = len(entries)
    entry = entries[index - 1] if 1 <= index <= len(entries) else None
    return entry if isinstance(entry, dict) else {"url": "about:blank"}


def check_acyclic(parents: Mapping[str, str | None]) -> None:
    for start in parents:
        seen = {start}
        node = parents[start]
        while node is not None:
            if node in seen:
                raise ValueError(f"Tab {start} is part of a Sidebery parent cycle")
            seen.add(node)
            node = parents.get(node)


def convert(window: Mapping[str, Any], name: str, containers_file: Path | None = None) -> JSONObject:
    if not isinstance(window, Mapping):
        raise ValueError("The Firefox window record is malformed")
    if window.get("isPrivate") or window.get("groups") or window.get("splitViews"):
        raise ValueError("Private windows, native tab groups and split views are unsupported")
    tabs = window.get("tabs")
    if not isinstance(tabs, list) or not tabs or not all(isinstance(tab, dict) for tab in tabs):
        raise ValueError("The Firefox window has no readable tabs")
    selection = window.get("selected")
    if type(selection) is not int or not 1 <= selection <= len(tabs):
        raise ValueError("The selected tab is missing from the Firefox window")

    metadata = [sidebery_metadata(tab, position) for position, tab in enumerate(tabs, 1)]
    positions: dict[Any, str] = {}
    for index, meta in enumerate(metadata, 1):
        if "id" not in meta:
            continue
        if not isinstance(meta["id"], (int, str)):
            raise ValueError(f"Tab {index} has an invalid Sidebery tab ID")
        if meta["id"] in positions:
            raise ValueError("The source window has duplicate Sidebery tab IDs")
        positions[meta["id"]] = str(index)

    rows = []
    container_ids: set[int] = set()
    for position, (tab, meta) in enumerate(zip(tabs, metadata, strict=True), 1):
        entry = current_entry(tab)
        url = entry.get("url", "")
        if not isinstance(url, str):
            url = ""
        parsed = urlsplit(url)
        group = parsed.scheme == "moz-extension" and parsed.path == "/sidebery/group.html" and "id" in meta
        if not group and not (
            (parsed.scheme in {"http", "https"} and parsed.hostname) or url in {"about:blank", "about:newtab"}
        ):
            raise ValueError(f"Tab {position} has an unsupported URL scheme or page. No tabs were imported.")
        parent = meta.get("parentId", -1)
        if parent not in (-1, None) and (not isinstance(parent, (int, str)) or parent not in positions):
            raise ValueError(f"Tab {position} refers to a missing Sidebery parent")
        container = tab.get("userContextId", 0)
        if type(container) is not int or container < 0:
            raise ValueError(f"Tab {position} has an invalid container ID")
        if container:
            container_ids.add(container)
        title = meta.get("customTitle") or entry.get("title") or "New tab"
        row: JSONObject = {
            "id": str(position),
            "parentId": positions.get(parent),
            "folded": bool(meta.get("folded")),
            "pinned": bool(tab.get("pinned")),
            "active": position == selection,
            "title": title if isinstance(title, str) else "New tab",
            "containerId": str(container) if container else None,
        }
        if group:
            row["title"] = meta.get("customTitle") or unquote(parsed.fragment) or row["title"]
            row["group"] = True
        else:
            row["url"] = url
        if meta.get("customTitle"):
            row["label"] = meta["customTitle"]
        rows.append(row)
    check_acyclic({row["id"]: row["parentId"] for row in rows})
    return {"name": name, "tabs": rows, "containers": container_specs(containers_file, container_ids)}


def choose_window(
    source: Path, topic: str | None, number: int | None, containers: Path | None
) -> tuple[JSONObject, str, Path | None]:
    if source.is_dir():
        manifest = load_json(source / "windows.json", "Archive index")
        rows = manifest.get("windows") if isinstance(manifest, dict) else None
        if not isinstance(rows, list) or not isinstance(manifest.get("session"), str):
            raise ValueError(f"{source / 'windows.json'} is not a valid archive index")
        rows = [row for row in rows if isinstance(row, dict)]
        if topic is None and number is None:
            raise ValueError("Select one archived topic with --topic or --window")
        if topic is not None:
            matches = [row for row in rows if str(row.get("name", "")).casefold() == topic.casefold()]
        else:
            matches = [row for row in rows if row.get("number") == number]
        if len(matches) != 1:
            raise ValueError("Expected exactly one matching topic")
        row = matches[0]
        session = read_session(source / manifest["session"], manifest.get("sha256"))
        windows = session["windows"]
        index = row.get("number")
        if type(index) is not int or not 1 <= index <= len(windows):
            raise ValueError(f"The archive index refers to window {index}, but the session has {len(windows)}")
        name = row.get("name")
        return (
            windows[index - 1],
            name if isinstance(name, str) else f"Sidebery window {index}",
            (containers or source / "containers.json"),
        )

    if topic is not None:
        raise ValueError("--topic requires an archive directory with windows.json")
    session = read_session(source)
    windows = session["windows"]
    if number is None and len(windows) != 1:
        raise ValueError(f"The session has {len(windows)} windows; select one with --window")
    number = 1 if number is None else number
    if not 1 <= number <= len(windows):
        raise ValueError(f"Window number is out of range (1-{len(windows)})")
    return windows[number - 1], f"Sidebery window {number}", containers


def write_private(path: Path, params: JSONObject) -> None:
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        raise ValueError(f"{path} already exists; choose a new --output path") from None
    with os.fdopen(fd, "w", encoding="utf-8") as output:
        json.dump(params, output, indent=2, ensure_ascii=False)
        output.write("\n")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="sidebery.py",
        description="Import a named Sidebery window from Firefox session data.",
        epilog="exit status: 0 success, 1 import failed, 2 invalid usage, 130 interrupted",
    )
    parser.add_argument("source", type=Path, help="the bw archive directory or a saved .jsonlz4 file")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--topic", help="exact topic name in the archive")
    selection.add_argument("--window", type=int, metavar="N", help="one-based window number")
    parser.add_argument("--name", help="name of the imported context")
    parser.add_argument("--containers", type=Path, metavar="FILE", help="source Firefox containers.json")
    parser.add_argument(
        "--create-containers", action="store_true", help="create missing identities in the destination profile"
    )
    parser.add_argument(
        "--output", type=Path, metavar="FILE", help="write a private import JSON file instead of sending it to Firefox"
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    window, name, containers = choose_window(args.source, args.topic, args.window, args.containers)
    params = convert(window, args.name or name, containers)
    params["createContainers"] = args.create_containers
    if args.output:
        write_private(args.output, params)
        print(f"Wrote {len(params['tabs'])} tabs to {args.output}")
        return 0

    result = request_api("context.import", params)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    if not result.get("ok"):
        print("Direct import is unavailable through the local socket; use --output instead.", file=sys.stderr)
        return 1
    return 0


def run(argv: Sequence[str] | None = None) -> int:
    try:
        return main(argv)
    except (OSError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(run())
