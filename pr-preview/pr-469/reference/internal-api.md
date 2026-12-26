# Internal API

> The messages that Context Tree's own pages send to its background script, for people who work on its code.

This page is for people who work on Context Tree's code. Other programs can't use these methods. They use the [local API](https://pimlock.github.io/context-tree/pr-preview/pr-469/reference/api.md).

These methods are available only to Context Tree's own Firefox pages (sidebar, palette, settings). A failed call returns `{ok: false, error, code, params}`: `error` is the English message, and `code` and `params` identify it for translation (see `extension/errors.js`). The local socket returns only `error`.

| Method | Parameters |
| --- | --- |
| `window.list`, `context.list` | None |
| `context.get` | `contextId` |
| `context.import` | `name`, `tabs`, optional `containers` and `createContainers`. A tab with a `label` can carry its page's own title in `pageTitle` |
| `context.bind` | `windowId`, `name`. In a window that is older than its context, it changes only the name |
| `context.create` | `name` — opens a new focused window saved as a context with that name |
| `context.rename` | `contextId`, `name` — renames an open or saved context without changing its tabs |
| `tree.get` | `windowId` |
| `context.save` | `windowId`, optional `drops` (see `context.park`) |
| `context.delete` | `contextId`, `expectedTabs` (saved tab count; context must be closed) |
| `context.park` | `windowId`, optional `name`, optional `drops`: IDs of saved tabs that may go. If others that the user didn't close would go, nothing happens and it fails with `savedTabsNotOpen`. `context.list` lists them all as `drops`, and for a context with several windows, those that archiving would remove as `archive.drops` |
| `context.open-missing` | `windowId`. Opens those tabs in the window |
| `context.open` | `contextId` |
| `context.switch` | Destination `contextId`, optional source `windowId` (defaults to last focused window), optional `drops` |
| `palette.tabs` | `windowId`, optional `all`, `recent`, `includeNotes`, `includeUnnamed` |
| `tab.closed.list` | None |
| `tab.closed.restore` | `sessionId` from `tab.closed.list`, or `latest: true` and `windowId` for the last tab closed in that window |
| `branch.undo` | None |
| `tab.note.get` | `tabId`, and `windowId` or `contextId` |
| `tab.note.set` | `tabId`, `note` (empty string clears), and `windowId` or `contextId` |
| `tab.name.set` | `tabId`, `name` (at most 200 characters; empty, the page title itself, or the URL while the page title is unknown, clears), and `windowId` or `contextId` |
| `tab.open` | `windowId`, `url`, optional `active`, and `parentId` or `afterId` (opens a sibling after that tab) |
| `tab.duplicate` | `windowId`, `tabIds` |
| `tab.move` | Source `windowId`, destination `contextId` or `newContextName` (opens a new context in a background window), `tabIds`, optional `includeDescendants` |
| `tab.unload`, `tab.reload` | `windowId`, `tabIds` |
| `tab.mute` | `windowId`, `tabIds`, `muted` |
| `tab.close` | `windowId` or `contextId`, `tabIds`, optional `includeFoldedBranches` or `includeDescendants` |
| `tab.focus` | `windowId`, `tabId` |
| `tab.previous` | `windowId`; shows the tab viewed before the current one there |
| `tab.pin` | `windowId`, `tabId` or `tabIds`, `pinned`. A pinned child leaves its unpinned branch with its own children |
| `tab.fold` | `windowId`, `tabId`, `folded` |
| `tab.place` | `windowId`, `tabId`, `targetId`, `position` (`before`, `after`, or `inside`). A pinned tab cannot go inside an unpinned one |
| `tab.reparent` | `windowId`, `tabId`, `parentId` or `null`. A pinned tab can only have a pinned parent |

**Design references**

Sidebery's session-backed tree metadata and snapshots and Session Flow's open/parked window model informed the design (all source code here is written from scratch):

- [Sidebery tree restore](https://github.com/mbnuqw/sidebery/blob/v5.6.1/src/services/tabs.fg.ts#L597-L629)
- [Session Flow window actions](https://github.com/PaxIgnis/SessionFlow/blob/v0.2.0/src/services/background-tree-window-actions.ts#L472-L655)
- [Firefox Native Messaging (MDN)](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)
