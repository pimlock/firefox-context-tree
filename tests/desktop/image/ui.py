"""Prints the visible accessible elements of Firefox as JSON, with the screen position of each center."""

import json
from typing import Any

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402

STATES = {
    "focused": Atspi.StateType.FOCUSED,
    "selected": Atspi.StateType.SELECTED,
    "checked": Atspi.StateType.CHECKED,
    "expanded": Atspi.StateType.EXPANDED,
}


def walk(node: Any, found: list[dict[str, Any]]) -> None:
    try:
        states = node.get_state_set()
        role = node.get_role_name()
        if role != "application" and not states.contains(Atspi.StateType.SHOWING):
            return
        name = node.get_name() or ""
        if name and role != "application":
            box = node.get_extents(Atspi.CoordType.SCREEN)
            if box.width > 0 and box.height > 0:
                found.append(
                    {
                        "role": role,
                        "name": name,
                        "x": box.x + box.width // 2,
                        "y": box.y + box.height // 2,
                        "width": box.width,
                        "height": box.height,
                        "states": [label for label, state in STATES.items() if states.contains(state)],
                    }
                )
        children = [node.get_child_at_index(index) for index in range(node.get_child_count())]
    except GLib.Error:
        # The element went away while we were reading it.
        return
    for child in children:
        if child is not None:
            walk(child, found)


def trim_parent_rows(elements: list[dict[str, Any]]) -> None:
    """An expanded tree item's box includes its children, so its center is on a child. Keep only its own row."""
    rows = [(item, item["y"] - item["height"] // 2) for item in elements if item["role"] == "tree item"]
    for item, top in rows:
        nested = [other for _, other in rows if top < other < top + item["height"] - 1]
        if nested:
            item["height"] = min(nested) - top
            item["y"] = top + item["height"] // 2


if __name__ == "__main__":
    elements: list[dict[str, Any]] = []
    desktop = Atspi.get_desktop(0)
    for index in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(index)
        if app is not None and "firefox" in (app.get_name() or "").lower():
            walk(app, elements)
    trim_parent_rows(elements)
    print(json.dumps(elements))
