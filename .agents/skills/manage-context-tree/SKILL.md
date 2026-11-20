---
name: manage-context-tree
description: Use Firefox Context Tree's local API to find tabs and contexts, annotate tabs, move branches, save or restore contexts, or undo a branch closure. Use Sidebery session tools for profile or archive changes.
---

# Manage Context Tree

Use the local Firefox API for live and saved Context Tree data. Read the API table in the Context Tree repository README for current method names and parameters. The default checkout is `~/dev/firefox-context-tree`. Use the source checkout's CLI so the client version is clear.

```sh
repo="$HOME/dev/firefox-context-tree"
uv run "$repo/bridge/bridge.py" call context.list
uv run "$repo/bridge/bridge.py" call window.list
```

A reply with `ok: true` confirms the connection. If the socket is missing or refuses connections, check whether Firefox is running and Context Tree is loaded. The sidebar's **Connect CLI** reconnects the host. If the host is unregistered, `uv run "$repo/bridge/bridge.py" install` registers it for the current macOS account. When a method is unknown, compare the running extension with the checkout before retrying a mutation.

## Find the target

- Use `context.list` to resolve names to stable context IDs. A null `windowId` means the context is parked.
- Use `tree.get` with a live window ID. Use `context.get` with a parked context ID. For cross-context lookup, use `palette.tabs` with a live source `windowId` and `all: true` or `recent: true`.
- Use stable tab IDs from these responses. Native Firefox IDs in `tabId` fields from `tree.get` are for browser internals. The API expects the node's `id`, which survives moves and restoration. Compare context, title, URL, and tree position if multiple tabs match.
- Inspect only the fields the task needs. Browser URLs and notes may contain private material.

## Change and verify

Use the requested scope and verify through the same API. Live tab state can differ from the last saved snapshot. Use `tree.get` for live verification.

For a tab note, call `tab.note.get` before replacing existing text. Set the full text with `tab.note.set`, then read it back. A context ID works for open and parked contexts. Use a window ID for an unnamed live window. An empty note clears it.

```sh
uv run "$repo/bridge/bridge.py" call tab.note.set '{"contextId":"CONTEXT_ID","tabId":"TAB_ID","note":"Read this before the next review."}'
uv run "$repo/bridge/bridge.py" call tab.note.get '{"contextId":"CONTEXT_ID","tabId":"TAB_ID"}'
```

Use `tab.place` for row order and parenting within a window. Use `tab.move` with `includeDescendants: true` to move a branch across contexts. Moving to a parked context opens the destination in the background. Check both trees after moving.

Use `context.open` to open or focus a context. Use `context.switch` only when the user asks to save and close the source window while opening the destination. Use an explicit source window ID when the active window is uncertain. Before closing tabs or replacing a context, identify the precise branch or window and make sure the requested action covers it. `branch.undo` restores the latest recorded Context Tree branch closure. It recreates tabs from saved URLs and tree metadata.

After a timeout on a write, inspect the current state before retrying. Do not retry a close, move, or undo blindly.
