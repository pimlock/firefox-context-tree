# Action & Internal API

> Protocol v2 local socket flow and internal Firefox extension API reference.

## Action API flow (protocol v2)

The local socket accepts one newline-terminated protocol v2 JSON request per connection and replies with `{"ok":true,"result":...}` or `{"ok":false,"error":"..."}`. This is a local Unix socket protocol, not HTTP. Real tokens and SHA-256 digests are 64 hexadecimal characters.

### Sequence

1. **Prepare**: The CLI generates a fresh random request token and sends its SHA-256 digest with the operations via `action.prepare`. Firefox resolves targets and snapshots the current state without modifying tabs, returning a request ID and comparison code.
2. **Approve**: The user approves the batch in Firefox Settings (via trusted internal messages, never over the socket)—or Firefox auto-approves if an active 5-minute window or persistent auto-approval policy is enabled.
3. **Execute**: The CLI sends `action.execute` with the request ID and original request token. Firefox verifies the token, snapshot, and deadline, executes the batch once, and returns a receipt.
4. **Status**: `action.status` takes the same `id` and `token` fields and returns the current execution state or receipt.

### Example payloads

Prepare a batch:

```json
{
  "v": 2,
  "method": "action.prepare",
  "digest": "<SHA-256 of request token>",
  "operations": [
    {
      "type": "note",
      "context": "Documentation",
      "tabId": "<stable tab ID>",
      "note": "Reference guide"
    }
  ]
}
```

Trusted internal approval messages (accepted only from the extension's Settings page, never over the socket):

```json
{"actionSettings": "approve", "id": "<request ID>"}
{"actionSettings": "approve-window", "scope": "all-clients"}
{"actionSettings": "revoke-window", "windowId": "<approval window ID>"}
```

Execute or query status:

```json
{
  "v": 2,
  "method": "action.execute",
  "id": "<request ID>",
  "token": "<request token>"
}
```

Batches authorized during an active 5-minute window may include `approvalWindow: {"id":"...","expiresAt":...,"scope":"all-clients"}` metadata in status and execution responses.

## Internal Firefox API

These methods are available only to Context Tree's own Firefox pages (sidebar, palette, settings). A failed call returns `{ok: false, error, code, params}`: `error` is the English message, and `code` and `params` identify it for translation (see `extension/errors.js`). The local socket returns only `error`.

| Method | Parameters |
| --- | --- |
| `window.list`, `context.list` | None |
| `context.get` | `contextId` |
| `context.import` | `name`, `tabs`, optional `containers` and `createContainers` |
| `context.bind` | `windowId`, `name` |
| `context.create` | `name` — opens a new focused window saved as a context with that name |
| `context.rename` | `contextId`, `name` — renames an open or saved context without changing its tabs |
| `context.save`, `tree.get` | `windowId` |
| `context.delete` | `contextId`, `expectedTabs` (saved tab count; context must be closed) |
| `context.park` | `windowId`, optional `name` |
| `context.open` | `contextId` |
| `context.switch` | Destination `contextId`, optional source `windowId` (defaults to last focused window) |
| `palette.tabs` | `windowId`, optional `all`, `recent`, `includeNotes`, `includeUnnamed` |
| `tab.closed.list` | None |
| `tab.closed.restore` | `sessionId` from `tab.closed.list`, or `latest: true` and `windowId` for the last tab closed in that window |
| `branch.undo` | None |
| `tab.note.get` | `tabId`, and `windowId` or `contextId` |
| `tab.note.set` | `tabId`, `note` (empty string clears), and `windowId` or `contextId` |
| `tab.name.set` | `tabId`, `name` (at most 200 characters; empty, or the page title itself, clears), and `windowId` or `contextId` |
| `tab.open` | `windowId`, `url`, optional `active`, and `parentId` or `afterId` (opens a sibling after that tab) |
| `tab.duplicate` | `windowId`, `tabIds` |
| `tab.move` | Source `windowId`, destination `contextId` or `newContextName` (opens a new context in a background window), `tabIds`, optional `includeDescendants` |
| `tab.unload`, `tab.reload` | `windowId`, `tabIds` |
| `tab.mute` | `windowId`, `tabIds`, `muted` |
| `tab.close` | `windowId` or `contextId`, `tabIds`, optional `includeFoldedBranches` or `includeDescendants` |
| `tab.focus` | `windowId`, `tabId` |
| `tab.pin` | `windowId`, `tabId` or `tabIds`, `pinned` |
| `tab.fold` | `windowId`, `tabId`, `folded` |
| `tab.place` | `windowId`, `tabId`, `targetId`, `position` (`before`, `after`, or `inside`) |
| `tab.reparent` | `windowId`, `tabId`, `parentId` or `null` |

## Design references

Sidebery's session-backed tree metadata and snapshots and Session Flow's open/parked window model informed the design (all source code here is written from scratch):

- [Sidebery tree restore](https://github.com/mbnuqw/sidebery/blob/v5.6.1/src/services/tabs.fg.ts#L597-L629)
- [Session Flow window actions](https://github.com/PaxIgnis/SessionFlow/blob/v0.2.0/src/services/background-tree-window-actions.ts#L472-L655)
- [Firefox Native Messaging (MDN)](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)
