from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

ICON = {"type": "fileicon", "path": "/Applications/Firefox.app"}
HOST = Path(os.environ.get("CONTEXT_TREE_BRIDGE", Path.home() / ".context-tree/bridge.py"))
UID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"


def api(method, params=None):
    if not HOST.is_file():
        raise ValueError("Install the Context Tree CLI host first.")
    spec = spec_from_file_location("context_tree_bridge", HOST)
    bridge = module_from_spec(spec)
    spec.loader.exec_module(bridge)
    reply = bridge.request_api(method, params or {})
    if not reply["ok"]:
        raise ValueError(reply["error"])
    return reply["result"]


def matches(query, text):
    return all(term in text.casefold() for term in query.casefold().split())


def context_rows(catalog, query, switching):
    items = []
    for number, context in enumerate(catalog, 1):
        if not matches(query, f'{number} {context["name"]}'):
            continue
        live = context["windowId"] is not None
        status = "Open" if live else f'{context["tabs"]} saved tabs'
        action = "Return to switch" if switching else "Return to open"
        items.append({
            "uid": context["id"],
            "title": context["name"],
            "subtitle": f"{status} · Tab to browse · {action}",
            "arg": context["id"],
            "autocomplete": f"{number}/",
            "icon": ICON,
        })
    return items


def tab_rows(context, query):
    if context["windowId"] is None:
        tabs = api("context.get", {"contextId": context["id"]})["tabs"]
    else:
        tabs = api("tree.get", {"windowId": context["windowId"]})
    children = {}
    by_id = {tab["id"]: tab for tab in tabs}
    for tab in tabs:
        parent = tab["parentId"] if tab["parentId"] in by_id else None
        children.setdefault(parent, []).append(tab)
    items = []
    pending = [(tab, ()) for tab in reversed(children.get(None, []))]
    seen = set()
    while pending:
        tab, ancestors = pending.pop()
        if tab["id"] in seen:
            continue
        seen.add(tab["id"])
        name = tab["title"]
        domain = urlsplit(tab.get("url") or "").hostname or ""
        details = " · ".join(filter(None, (" › ".join(ancestors), domain)))
        if matches(query, f"{name} {details}"):
            items.append({
                "uid": tab["id"],
                "title": ("↳ " if ancestors else "") + name,
                "subtitle": details or context["name"],
                "arg": f'{context["id"]}:{tab["id"]}',
                "icon": ICON,
            })
        pending.extend((child, (*ancestors, name)) for child in reversed(children.get(tab["id"], [])))
    return items


def list_contexts(query, switching):
    catalog = sorted(api("context.list"), key=lambda context: (context["name"].casefold(), context["id"]))
    if not catalog:
        return {"items": [{"title": "No Context Tree contexts yet", "subtitle": "Name a Firefox window or import a saved context.", "valid": False}]}
    prefix = re.fullmatch(r"([1-9][0-9]*)/\s*(.*)", query.strip())
    if prefix:
        number = int(prefix[1])
        items = tab_rows(catalog[number - 1], prefix[2]) if number <= len(catalog) else []
        fallback = "No matching tabs"
    else:
        items = context_rows(catalog, query, switching)
        fallback = "No matching contexts"
    return {"skipknowledge": bool(prefix), "items": items or [{"title": fallback, "valid": False}]}


def activate(selection, switching):
    if not re.fullmatch(rf"{UID}(?::{UID})?", selection):
        raise ValueError("Choose a context or tab from Alfred.")
    context_id, _, tab_id = selection.partition(":")
    method = "context.switch" if switching else "context.open"
    window = api(method, {"contextId": context_id})
    if tab_id:
        api("tab.focus", {"windowId": window["windowId"], "tabId": tab_id})
    return "Switched context." if switching else "Opened context."


def main():
    mode = sys.argv[1]
    value = sys.argv[2] if len(sys.argv) > 2 else ""
    if mode in {"list", "list-switch"}:
        try:
            result = list_contexts(value, switching=mode == "list-switch")
        except (OSError, ValueError) as error:
            result = {"items": [{"title": "Context Tree unavailable", "subtitle": str(error), "valid": False}]}
        print(json.dumps(result))
    elif mode in {"restore", "switch"}:
        try:
            print(activate(value, switching=mode == "switch"))
        except (OSError, ValueError) as error:
            print(error)


if __name__ == "__main__":
    main()
