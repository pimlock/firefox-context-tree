# /// script
# requires-python = ">=3.10"
# dependencies = ["lz4==4.4.5"]
# ///
import argparse
import hashlib
import json
import os
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

import lz4.block

from bridge import request_api

MAGIC = b"mozLz40\0"
SIDE_BERY = "extension:{3c078156-979c-498b-8990-85f7987dd929}:data"
BUILT_IN_NAMES = {1: "Personal", 2: "Work", 3: "Banking", 4: "Shopping"}


def read_session(path, checksum=None):
    raw = path.read_bytes()
    if checksum and hashlib.sha256(raw).hexdigest() != checksum:
        raise ValueError("The archive does not match its index checksum")
    if not raw.startswith(MAGIC):
        raise ValueError("Expected a Firefox sessionstore.jsonlz4 file")
    return json.loads(lz4.block.decompress(raw[len(MAGIC) :]))


def container_specs(path, ids):
    if not ids:
        return []
    if not path:
        raise ValueError("Use --containers with the source profile's containers.json")
    identities = json.loads(path.read_bytes())["identities"]
    public = {item["userContextId"]: item for item in identities if item.get("public")}
    specs = []
    for container_id in sorted(ids):
        item = public.get(container_id)
        if not item:
            raise ValueError(f"Source container {container_id} is unavailable or private")
        name = item.get("name") or BUILT_IN_NAMES.get(container_id)
        if not name:
            raise ValueError(f"Source container {container_id} has no readable name")
        specs.append({"id": str(container_id), "name": name, "color": item["color"], "icon": item["icon"]})
    return specs


def convert(window, name, containers_file=None):
    if window.get("isPrivate") or window.get("groups") or window.get("splitViews"):
        raise ValueError("Private windows, native tab groups and split views are unsupported")
    tabs = window["tabs"]
    selection = window.get("selected")
    if type(selection) is not int or not 1 <= selection <= len(tabs):
        raise ValueError("The selected tab is missing from the Firefox window")

    metadata = [json.loads(tab.get("extData", {}).get(SIDE_BERY, "{}")) for tab in tabs]
    positions = {}
    for index, meta in enumerate(metadata, 1):
        if "id" not in meta:
            continue
        if meta["id"] in positions:
            raise ValueError("The source window has duplicate Sidebery tab IDs")
        positions[meta["id"]] = str(index)

    rows = []
    container_ids = set()
    for position, (tab, meta) in enumerate(zip(tabs, metadata, strict=True), 1):
        entries = tab.get("entries", [])
        index = tab.get("index", len(entries)) - 1
        entry = entries[index] if 0 <= index < len(entries) else {"url": "about:blank"}
        url = entry.get("url", "")
        parsed = urlsplit(url)
        group = parsed.scheme == "moz-extension" and parsed.path == "/sidebery/group.html" and "id" in meta
        if not group and not (
            parsed.scheme in {"http", "https"} and parsed.hostname or url in {"about:blank", "about:newtab"}
        ):
            raise ValueError(f"Tab {position} has an unsupported URL scheme or page. No tabs were imported.")
        parent = meta.get("parentId", -1)
        if parent not in (-1, None) and parent not in positions:
            raise ValueError(f"Tab {position} refers to a missing Sidebery parent")
        container = tab.get("userContextId", 0)
        if container:
            container_ids.add(container)
        row = {
            "id": str(position),
            "parentId": positions.get(parent),
            "folded": bool(meta.get("folded")),
            "pinned": bool(tab.get("pinned")),
            "active": position == selection,
            "title": meta.get("customTitle") or entry.get("title") or "New tab",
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
    return {"name": name, "tabs": rows, "containers": container_specs(containers_file, container_ids)}


def choose_window(source, topic, number, containers):
    if source.is_dir():
        manifest = json.loads((source / "windows.json").read_bytes())
        if topic is None and number is None:
            raise ValueError("Select one archived topic with --topic or --window")
        if topic is not None:
            matches = [row for row in manifest["windows"] if row["name"].casefold() == topic.casefold()]
        else:
            matches = [row for row in manifest["windows"] if row["number"] == number]
        if len(matches) != 1:
            raise ValueError("Expected exactly one matching topic")
        row = matches[0]
        session = read_session(source / manifest["session"], manifest["sha256"])
        containers = containers or (source / "containers.json")
        return session["windows"][row["number"] - 1], row["name"], containers

    if topic is not None:
        raise ValueError("--topic requires an archive directory with windows.json")
    session = read_session(source)
    windows = session["windows"]
    if number is None and len(windows) != 1:
        raise ValueError("Select a source window with --window")
    number = 1 if number is None else number
    if not 1 <= number <= len(windows):
        raise ValueError("Window number is out of range")
    return windows[number - 1], f"Sidebery window {number}", containers


def main():
    parser = argparse.ArgumentParser(description="Import a named Sidebery window from Firefox session data")
    parser.add_argument("source", type=Path, help="The bw archive directory or a saved .jsonlz4 file")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--topic", help="Exact topic name in the archive")
    selection.add_argument("--window", type=int, help="One-based window number")
    parser.add_argument("--name", help="Name of the imported context")
    parser.add_argument("--containers", type=Path, help="Source Firefox containers.json")
    parser.add_argument(
        "--create-containers", action="store_true", help="Create missing identities in the destination profile"
    )
    parser.add_argument("--output", type=Path, help="Write a private import JSON file instead of sending it to Firefox")
    args = parser.parse_args()

    window, name, containers = choose_window(args.source, args.topic, args.window, args.containers)
    params = convert(window, args.name or name, containers)
    params["createContainers"] = args.create_containers
    if args.output:
        fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as output:
            json.dump(params, output, indent=2, ensure_ascii=False)
            output.write("\n")
        print(f"Wrote {len(params['tabs'])} tabs to {args.output}")
        return 0

    result = request_api("context.import", params)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (KeyError, OSError, RuntimeError, ValueError) as error:
        print(error, file=sys.stderr)
        raise SystemExit(1)
