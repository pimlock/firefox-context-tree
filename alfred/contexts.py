"""Alfred script filter for Context Tree, using the paired read-only socket.

The workflow reads open web tabs in the contexts approved for the read-only pairing.
Return brings the chosen tab to the front (``review.focus``), or opens its URL if it is gone.
Cmd+Return copies the URL. The workflow never changes tabs.
"""

import json
import os
import re
import subprocess
import sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import ModuleType
from typing import Any
from urllib.parse import urlsplit

ICON = {"type": "fileicon", "path": "/Applications/Firefox.app"}
FIREFOX = "org.mozilla.firefox"
HOST = Path(os.environ.get("CONTEXT_TREE_BRIDGE", Path.home() / ".context-tree/bridge.py"))
JSONObject = dict[str, Any]
PAIR_HINT = "Run `uv run bridge/bridge.py pair-review`, then approve the code in Context Tree Settings."


class NotPairedError(ValueError):
    """The read-only credential is missing or Firefox no longer accepts it."""


def load_bridge() -> ModuleType:
    if not HOST.is_file():
        raise ValueError("Install the Context Tree host first: uv run bridge/bridge.py install")
    spec = spec_from_file_location("context_tree_bridge", HOST)
    if spec is None or spec.loader is None:
        raise ValueError(f"Cannot load the Context Tree host from {HOST}.")
    bridge = module_from_spec(spec)
    spec.loader.exec_module(bridge)
    return bridge


def review(method: str, **fields: str) -> Any:
    bridge = load_bridge()
    try:
        token = bridge.load_review_token()
    except ValueError as error:
        raise NotPairedError(str(error)) from None
    reply = bridge.request_review({"v": bridge.REVIEW_PROTOCOL, "method": method, "token": token, **fields})
    if not reply.get("ok"):
        reason = str(reply.get("error") or "Firefox rejected the request.")
        raise NotPairedError(reason) if "not approved" in reason else ValueError(reason)
    return reply.get("result")


def read_contexts() -> list[JSONObject]:
    """Return the approved open contexts with their web tabs, as sent by ``review.tabs``.

    Parked contexts are left out: ``review.focus`` cannot switch to a tab that is not open.
    """
    result = review("review.tabs")
    if not isinstance(result, list):
        raise ValueError("Unexpected reply from the Context Tree host.")
    result = [context for context in result if context.get("state") != "parked"]
    return sorted(result, key=lambda context: (context["name"].casefold(), context["id"]))


def matches(query: str, text: str) -> bool:
    return all(term in text.casefold() for term in query.casefold().split())


def note_excerpt(note: str, query: str) -> str:
    text = " ".join(note.split())
    normalized = text.casefold()
    first_match = next((position for word in query.casefold().split() if (position := normalized.find(word)) >= 0), 0)
    start = max(0, first_match - 18)
    end = start + 125
    return ("…" if start else "") + text[start:end] + ("…" if end < len(text) else "")


def context_rows(catalog: list[JSONObject], query: str) -> list[JSONObject]:
    items = []
    for number, context in enumerate(catalog, 1):
        if not matches(query, f"{number} {context['name']}"):
            continue
        count = len(context["tabs"])
        items.append(
            {
                "uid": context["id"],
                "title": context["name"],
                "subtitle": f"{count} web tab{'' if count == 1 else 's'} · Return or Tab to browse",
                "autocomplete": f"{number}/",
                "valid": False,
                "icon": ICON,
            }
        )
    return items


def tab_rows(context: JSONObject, query: str, include_context: bool = False) -> list[JSONObject]:
    tabs = context["tabs"]
    by_id = {tab["id"]: tab for tab in tabs}
    children: dict[str | None, list[JSONObject]] = {}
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
        name = tab["title"] or tab["url"]
        url = tab["url"]
        trail = " › ".join(ancestors)
        note = tab.get("note") or ""
        if matches(query, f"{name} {url} {trail} {context['name']} {note}"):
            details = " · ".join(
                filter(
                    None,
                    (
                        context["name"] if include_context else "",
                        note_excerpt(note, query) if note else "",
                        trail,
                        urlsplit(url).hostname or "",
                    ),
                )
            )
            items.append(
                {
                    "uid": f"{context['id']}:{tab['id']}",
                    "title": ("↳ " if ancestors else "") + name,
                    "subtitle": details or context["name"],
                    "arg": f"{context['id']}:{tab['id']}",
                    "variables": {"CONTEXT_TREE_URL": url},
                    "quicklookurl": url,
                    "text": {"copy": url, "largetype": url},
                    "mods": {"cmd": {"arg": url, "subtitle": f"Copy {url}"}},
                    "icon": ICON,
                }
            )
        pending.extend((child, (*ancestors, name)) for child in reversed(children.get(tab["id"], [])))
    return items


def message(title: str, subtitle: str = "") -> JSONObject:
    return {"items": [{"title": title, "subtitle": subtitle, "valid": False}]}


def search_tabs(query: str) -> JSONObject:
    if not query.strip():
        return message("Search Firefox tabs", "Type a title, URL, context, or note.")
    items = [row for context in read_contexts() for row in tab_rows(context, query, include_context=True)]
    return {"skipknowledge": True, "items": items} if items else message("No matching tabs")


def list_contexts(query: str) -> JSONObject:
    catalog = read_contexts()
    if not catalog:
        return message("No approved open contexts", "Open a named context, or approve more in Context Tree Settings.")
    prefix = re.fullmatch(r"([1-9][0-9]*)/\s*(.*)", query.strip())
    if prefix:
        number = int(prefix[1])
        items = tab_rows(catalog[number - 1], prefix[2]) if number <= len(catalog) else []
        fallback = "No matching tabs"
    else:
        items = context_rows(catalog, query)
        fallback = "No matching contexts"
    return {"skipknowledge": bool(prefix), "items": items} if items else message(fallback)


def focus(selection: str, url: str) -> str:
    """Bring the selected tab to the front. If Firefox can't, open its URL instead."""
    context_id, _, tab_id = selection.partition(":")
    try:
        review("review.focus", contextId=context_id, tabId=tab_id)
    except ERRORS as error:
        if not url.startswith(("https://", "http://")):
            return str(error)
        subprocess.run(["open", "-b", FIREFOX, url], check=False)
        return f"Opened the URL in a new tab. {error}"
    subprocess.run(["open", "-b", FIREFOX], check=False)
    return ""


MODES = ("list", "search-tabs", "focus")
# Malformed replies surface as KeyError/TypeError; Alfred should show a message rather than a traceback.
ERRORS = (OSError, ValueError, KeyError, TypeError)


def main() -> int:
    if len(sys.argv) < 2 or sys.argv[1] not in MODES:
        print(f"usage: contexts.py {{{','.join(MODES)}}} [QUERY]", file=sys.stderr)
        return 2
    mode = sys.argv[1]
    value = sys.argv[2] if len(sys.argv) > 2 else ""
    if mode == "focus":
        # Printed text becomes an Alfred notification, so print nothing on success.
        print(focus(value, os.environ.get("CONTEXT_TREE_URL", "")), end="")
        return 0
    try:
        result = search_tabs(value) if mode == "search-tabs" else list_contexts(value)
    except NotPairedError:
        result = message("Pair Alfred with Context Tree", PAIR_HINT)
    except ERRORS as error:
        result = message("Context Tree unavailable", str(error))
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
