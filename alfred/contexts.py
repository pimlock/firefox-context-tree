import json
import os
import re
import sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

ICON = {"type": "fileicon", "path": "/Applications/Firefox.app"}
HOST = Path(os.environ.get("CONTEXT_TREE_BRIDGE", Path.home() / ".context-tree/bridge.py"))
JSONObject = dict[str, Any]
UID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"


def api(method: str, params: JSONObject | None = None) -> Any:
    if not HOST.is_file():
        raise ValueError("Install the Context Tree CLI host first.")
    spec = spec_from_file_location("context_tree_bridge", HOST)
    if spec is None or spec.loader is None:
        raise ValueError(f"Cannot load the Context Tree CLI host from {HOST}.")
    bridge = module_from_spec(spec)
    spec.loader.exec_module(bridge)
    reply = bridge.request_api(method, params or {})
    if not reply.get("ok"):
        raise ValueError(reply.get("error") or "Context Tree rejected the request.")
    return reply.get("result")


def matches(query: str, text: str) -> bool:
    return all(term in text.casefold() for term in query.casefold().split())


def context_rows(catalog: list[JSONObject], query: str, switching: bool) -> list[JSONObject]:
    items = []
    for number, context in enumerate(catalog, 1):
        if not matches(query, f"{number} {context['name']}"):
            continue
        live = context["windowId"] is not None
        status = "Open" if live else f"{context['tabs']} saved tabs"
        action = "Return to switch" if switching else "Return to open"
        items.append(
            {
                "uid": context["id"],
                "title": context["name"],
                "subtitle": f"{status} · Tab to browse · {action}",
                "arg": context["id"],
                "autocomplete": f"{number}/",
                "icon": ICON,
            }
        )
    return items


def note_excerpt(note: str, query: str) -> str:
    text = " ".join(note.split())
    normalized = text.casefold()
    first_match = next((position for word in query.casefold().split() if (position := normalized.find(word)) >= 0), 0)
    start = max(0, first_match - 18)
    end = start + 125
    return ("…" if start else "") + text[start:end] + ("…" if end < len(text) else "")


def tab_rows(context: JSONObject, query: str, include_context: bool = False) -> list[JSONObject]:
    if context["windowId"] is None:
        tabs = api("context.get", {"contextId": context["id"]})["tabs"]
    else:
        tabs = api("tree.get", {"windowId": context["windowId"]})
    children: dict[str | None, list[JSONObject]] = {}
    by_id = {tab["id"]: tab for tab in tabs}
    for tab in tabs:
        parent = tab["parentId"] if tab["parentId"] in by_id else None
        children.setdefault(parent, []).append(tab)
    items = []
    pending: list[tuple[JSONObject, tuple[str, ...]]] = [(tab, ()) for tab in reversed(children.get(None, []))]
    seen = set()
    while pending:
        tab, ancestors = pending.pop()
        if tab["id"] in seen:
            continue
        seen.add(tab["id"])
        name = tab["title"]
        url = tab.get("url") or ""
        domain = urlsplit(url).hostname or ""
        trail = " › ".join(ancestors)
        note = tab.get("note") or ""
        if matches(query, f"{name} {url} {trail} {context['name']} {note}"):
            details = " · ".join(
                filter(
                    None,
                    (
                        context["name"] if include_context else "",
                        note_excerpt(note, query),
                        trail,
                        domain,
                    ),
                )
            )
            prefix = context["id"] or f"window:{context['windowId']}"
            argument = f"{prefix}:{tab['id']}"
            items.append(
                {
                    "uid": argument,
                    "title": ("↳ " if ancestors else "") + name,
                    "subtitle": details or context["name"],
                    "arg": argument,
                    "icon": ICON,
                }
            )
        pending.extend((child, (*ancestors, name)) for child in reversed(children.get(tab["id"], [])))
    return items


def context_catalog() -> list[JSONObject]:
    return sorted(api("context.list"), key=lambda context: (context["name"].casefold(), context["id"]))


def search_tabs(query: str) -> JSONObject:
    if not query.strip():
        return {
            "items": [
                {"title": "Search all Firefox tabs", "subtitle": "Type a title, URL, context, or note.", "valid": False}
            ]
        }
    catalog = context_catalog()
    named_windows = {context["windowId"] for context in catalog}
    catalog.extend(
        {"id": None, "windowId": window["id"], "name": f"Unnamed window {window['id']}"}
        for window in api("window.list")
        if window["id"] not in named_windows and not window["contextId"]
    )
    items = [row for context in catalog for row in tab_rows(context, query, include_context=True)]
    return {"skipknowledge": True, "items": items or [{"title": "No matching tabs", "valid": False}]}


def list_contexts(query: str, switching: bool) -> JSONObject:
    catalog = context_catalog()
    if not catalog:
        return {
            "items": [
                {
                    "title": "No Context Tree contexts yet",
                    "subtitle": "Name a Firefox window or import a saved context.",
                    "valid": False,
                }
            ]
        }
    prefix = re.fullmatch(r"([1-9][0-9]*)/\s*(.*)", query.strip())
    if prefix:
        number = int(prefix[1])
        items = tab_rows(catalog[number - 1], prefix[2]) if number <= len(catalog) else []
        fallback = "No matching tabs"
    else:
        items = context_rows(catalog, query, switching)
        fallback = "No matching contexts"
    return {"skipknowledge": bool(prefix), "items": items or [{"title": fallback, "valid": False}]}


def activate(selection: str, switching: bool) -> str:
    unnamed = re.fullmatch(rf"window:(\d+):({UID})", selection)
    if unnamed and not switching:
        api("tab.reveal", {"windowId": int(unnamed[1]), "tabId": unnamed[2]})
        return "Opened tab."
    if not re.fullmatch(rf"{UID}(?::{UID})?", selection):
        raise ValueError("Choose a context or tab from Alfred.")
    context_id, _, tab_id = selection.partition(":")
    if tab_id and not switching:
        api("tab.reveal", {"contextId": context_id, "tabId": tab_id})
        return "Opened tab."
    method = "context.switch" if switching else "context.open"
    window = api(method, {"contextId": context_id})
    if tab_id:
        api("tab.focus", {"windowId": window["windowId"], "tabId": tab_id})
    message = "Switched context." if switching else "Opened context."
    return " ".join(filter(None, (message, window.get("warning"))))


MODES = ("list", "list-switch", "search-tabs", "restore", "switch")
# Malformed replies surface as KeyError/TypeError; Alfred should show a message rather than a traceback.
ERRORS = (OSError, ValueError, KeyError, TypeError)


def main() -> int:
    if len(sys.argv) < 2 or sys.argv[1] not in MODES:
        print(f"usage: contexts.py {{{','.join(MODES)}}} [QUERY]", file=sys.stderr)
        return 2
    mode = sys.argv[1]
    value = sys.argv[2] if len(sys.argv) > 2 else ""
    if mode in {"list", "list-switch", "search-tabs"}:
        try:
            result = (
                search_tabs(value) if mode == "search-tabs" else list_contexts(value, switching=mode == "list-switch")
            )
        except ERRORS as error:
            result = {"items": [{"title": "Context Tree unavailable", "subtitle": str(error), "valid": False}]}
        print(json.dumps(result))
    elif mode in {"restore", "switch"}:
        try:
            print(activate(value, switching=mode == "switch"))
        except ERRORS as error:
            # Exit 0 so Alfred still passes the message on to its notification.
            print(error)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
