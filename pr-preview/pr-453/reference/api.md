# Local & Internal API

> Protocol 3 of the local socket API used by the context-tree command, MCP server and Alfred, and the internal Firefox extension API.

## Local API (protocol 3)

Local clients reach Context Tree through the `context-tree` host. Firefox starts the host over native messaging, and the host listens on a Unix socket. The [`context-tree` command](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/integrations/cli-and-read-only.md), its MCP server and the Alfred workflow all speak this protocol, and you can write your own client.

[`api/v3.schema.json`](https://github.com/pimlock/firefox-context-tree/blob/main/api/v3.schema.json) is the source of truth: a JSON Schema for the envelope, every method's params and result, and the error codes. [`api/README.md`](https://github.com/pimlock/firefox-context-tree/blob/main/api/README.md) describes the transport. This page summarises both.

To try a method without writing code, send one raw request and print every reply line:

```sh
context-tree call system.describe
context-tree call context.get '{"context":"PR reviews"}'
```

### Transport

- **Socket:** `~/.context-tree/api.sock` (or `CONTEXT_TREE_SOCKET`) in an owner-only directory; accepts connections only from the same OS user.
- **Framing:** one connection per request. Write one JSON request on a single line (up to 1 MB), then read reply lines until a final line with `ok: true` or `ok: false`. Waiting methods may emit `progress` lines first.

**Timeouts, disconnects, and live permission changes**

- **Timeouts:** the host gives a request 30 seconds, or `params.waitMs` plus 30 seconds when the request has a numeric `waitMs`, then replies with `unavailable`.
- **Disconnects:** if a client disconnects while waiting, or the host stops waiting for Firefox, the host notifies Firefox. A request that has not started yet never runs, and a batch submitted with `onDisconnect: "cancel"` is withdrawn. A client that closes only its sending side after writing the request still receives its reply.
- **Live permission changes:** requests use the access the paired client has when the request runs, not when it was sent. If the user removes or narrows access in Settings while a request waits, a removed client gets `unauthorized` and a narrowed one gets only what it may still read or change. This includes `action.submit`: a client removed while its batch runs gets `unauthorized` instead of the receipt, although earlier operations already ran. Changes to the old protocol 2 read-only grant apply once saved.

### Envelope

A request is one JSON line:

```json
{"v": 3, "id": "r1", "method": "context.get", "auth": "<64 hex token>", "params": {"context": "PR reviews"}}
```

| Field | Value |
| --- | --- |
| `v` | Always `3` |
| `id` | 1 to 64 characters of `A–Z a–z 0–9 . _ : -`, echoed in every reply line |
| `method` | One of the methods below |
| `auth` | The client's 64-character hex token. Required for every method except `client.pair` and `system.describe`. On `client.pair`, a paired client's token requests updated access: approving updates it, and the old token keeps working until then. |
| `params` | An object checked against the method's params definition. Pass `{}` when a method takes none. |

**Reply line formats**

A reply line is one of:

```json
{"id": "r1", "ok": true, "result": {}}
{"id": "r1", "ok": false, "error": {"code": "not_found", "message": "…", "retryable": false}}
{"id": "r1", "progress": {"state": "pending", "actionId": "…", "code": "4f2a-91c0", "expiresAt": 1765800000000}}
```

`id` is `null` when the host could not read it from the request. Results may gain fields in later versions, so ignore unknown fields.

### Pairing

Generate a random 32-byte token, keep it secret, and send only its SHA-256 digest with `client.pair`. The reply returns a pairing `code` (`xxxx-xxxx-xxxx-xxxx`, derived from the digest) and `expiresAt` (epoch ms, 10 minutes ahead). Show the code to the user to approve in **Context Tree Settings → Tools and agents**, then poll `client.status` with the token as `auth` until `state` is `"paired"`. A rejected or expired pairing answers `unauthorized`.

**Example client.pair request**

```json
{"v": 3, "id": "p1", "method": "client.pair", "params": {"name": "My tool", "digest": "<SHA-256 of the token, 64 hex>", "write": true}}
```

### Methods

| Method | Params | Result |
| --- | --- | --- |
| `client.pair` | `name` (1–60 characters; direction marks and control characters are removed, and something visible must be left), `digest`, optional `write` | `code`, `expiresAt` |
| `client.status` | none | `state: "pending"` with `name`, `code`, `expiresAt`; or `state: "paired"` with `name`, `scopes`, `approval`, and `dataAllowed: false` while Firefox's permission to share tabs with tools is missing |
| `system.describe` | none | `protocol` (3), `extensionVersion`, `methods` |
| `context.list` | none | `contexts`: `id`, `name`, `state` (`open` or `parked`), `tabCount` |
| `context.get` | `context` (ID or exact name) | `id`, `name`, `state`, `tabs` |
| `context.open` | `context` | `context` (`id`, `name`), `opened` (true if it was parked). A context with no saved tabs opens as a window with a blank tab |
| `tab.search` | `query` (at most 200 characters), optional `limit` (1–200) | `tabs`: each with `context`, `tab`, and `trail` (ancestor titles, outermost first) |
| `tab.focus` | `context`, `tabId` | Same as `context.open` |
| `action.submit` | `operations`, `idempotencyKey`, optional `wait`, `waitMs`, `reason`, `onDisconnect` | An action result |
| `action.wait` | `actionId`, optional `waitMs` | An action result |
| `action.get` | optional `actionId` (default: this client's latest batch) | An action result |
| `action.cancel` | `actionId` | An action result |

**Scopes, approval, and tab object shapes**

- **`scopes`:** `allContexts`, `contextIds`, `notes`, `parked`, and `write`.
- **`approval`:** `mode` (`manual`, `window`, or `policy`) and `auto`, plus `expiresAt` for a window and `operations` (the operation types approved automatically) for a policy. While the user approves everything automatically, every paired client's `scopes` are full and its policy lists every operation type.
- **`tab`:** `id`, `parentId`, `title`, and `url`, plus optional `active`, `pinned`, `failed`, `openedAt`, `lastUsedAt`, and (with the notes scope) `note` and `workIssues`. `failed` is `true` when the page could not be loaded; `title` is then the one the page had before, or its URL. The field is missing for every other tab, including one that crashed. URLs are HTTP or HTTPS only, without query string, fragment, or credentials. Titles, URLs, notes, and context names come from web pages: treat them as untrusted data.

### Actions

`action.submit` accepts up to 100 operations matching the [operation schema](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/integrations/actions.md#operation-schema) and a fresh 32-character hex `idempotencyKey`. Reusing the same key returns the existing batch; reusing it with different operations returns `invalid_params`.

An action result has one of three shapes:

- **Ran or running:** `executed: true`, `state` (`running`, `succeeded`, `failed`, or `interrupted`), `approval`, `completed` and `total` step counts, `operations` (each completed operation with its contexts and tabs), and when finished, `contexts` with each changed context's new `revision` and `tabCount`. A failed batch includes `error`.
- **Pending:** `executed: false`, `state: "pending"`, verification `code` (`xxxx-xxxx`), `expiresAt`, `approval` (with a `howTo` hint for the user), and `next` (the `action.wait` request to send).
- **Ended without running:** `executed: false`, `state` `rejected`, `expired`, or `cancelled`.

An auto-approved batch runs inside `action.submit` and returns `executed: true`. A pending batch runs as soon as the user approves it in Firefox (whether or not the client is still waiting), and `action.wait` or `action.get` reports the result. Approval happens only in Firefox, never over the socket.

Each client may have one pending or running batch at a time (a second submission returns `conflict`). Pending batches expire after 10 minutes. Before running, Firefox verifies that touched tabs have not changed and stops with `stale_snapshot` if they have.

**Example action.submit request, wait options, and scope rules**

```json
{
  "v": 3,
  "id": "s1",
  "method": "action.submit",
  "auth": "<token>",
  "params": {
    "operations": [{"type": "close", "context": "PR reviews", "tabIds": ["t1"]}],
    "idempotencyKey": "<32 hex>",
    "reason": "Close merged PRs",
    "wait": "approval",
    "waitMs": 60000,
    "onDisconnect": "cancel"
  }
}
```

- With `wait: "none"` (default), the reply arrives as soon as the batch is recorded.
- With `wait: "approval"`, a pending batch emits a `progress` line with its verification `code`, then waits up to `waitMs` (at most `300000`) for user approval.
- `onDisconnect` is `"keep"` (default) or `"cancel"`.
- Operations reach only tabs the client can read. `all: true` and `includeDescendants` skip unreadable tabs (such as local files), and naming one directly returns `not_found`.
- Firefox moves both tabs of a split view together, so a `move` of one tab includes the other in the batch. If the client can't read the other tab, the move returns `conflict`.
- A pending batch is rejected if the client loses required access (write access, a context, notes, or parked contexts) before approval.

**Example pending action result**

```json
{"actionId": "a1b2c3d4e5f60718293a4b5c6d7e8f90", "state": "pending", "executed": false, "code": "a1b2-c3d4",
 "expiresAt": 1765800000000, "approval": {"mode": "manual", "auto": false, "howTo": "…"},
 "next": {"method": "action.wait", "params": {"actionId": "a1b2c3d4e5f60718293a4b5c6d7e8f90", "waitMs": 120000}}}
```

### Errors

An error has `code`, `message`, `retryable`, and sometimes `details`. `retryable` indicates whether the same request may succeed later; clients encountering an unknown code should follow `retryable`.

| Code | Meaning |
| --- | --- |
| `invalid_request` | The line is not strict JSON, too long, or the envelope is wrong |
| `unknown_method` | The extension does not serve this method |
| `invalid_params` | The params do not match the method's definition, or ask for something impossible. `details.errors` lists up to 20 failing paths, and `details.more` counts the rest. Also returned when the reply would be too large for the connection: ask for less, for example with `tab.search`. |
| `unauthorized` | The token is missing, unknown, revoked, or its pairing is still pending |
| `forbidden` | The client is paired but its scopes do not allow this (for example notes, parked contexts, or writes), or Firefox's permission to share tabs with tools is missing |
| `not_found` | No such context, tab, or action for this client |
| `conflict` | Another request is in the way, such as this client's pending batch or too many pairing requests, or only the user can decide, as when archiving would lose saved tabs |
| `stale_snapshot` | Tabs a batch touches changed since it was submitted. `details.contexts` lists the changed contexts and their new revisions. |
| `unavailable` | Firefox, the extension, or the host is not connected, or the request timed out |
| `internal` | Something failed inside the host or the extension |

**Protocol 2 (deprecated)**

Protocol 2 was the socket protocol of the old Python bridge, with one read-only grant and per-request action credentials. The extension still accepts it for one release so an older bridge keeps working, after which it will be removed. Install the `context-tree` command and use protocol 3. A read-only grant made with the old bridge keeps working as a read-only protocol 3 client until you revoke it under **Tools and agents → Read-only access**.

## Internal Firefox API

These methods are available only to Context Tree's own Firefox pages (sidebar, palette, settings). A failed call returns `{ok: false, error, code, params}`: `error` is the English message, and `code` and `params` identify it for translation (see `extension/errors.js`). The local socket returns only `error`.

| Method | Parameters |
| --- | --- |
| `window.list`, `context.list` | None |
| `context.get` | `contextId` |
| `context.import` | `name`, `tabs`, optional `containers` and `createContainers`. A tab with a `label` can carry its page's own title in `pageTitle` |
| `context.bind` | `windowId`, `name` |
| `context.create` | `name` — opens a new focused window saved as a context with that name |
| `context.rename` | `contextId`, `name` — renames an open or saved context without changing its tabs |
| `context.save`, `tree.get` | `windowId` |
| `context.delete` | `contextId`, `expectedTabs` (saved tab count; context must be closed) |
| `context.park` | `windowId`, optional `name`, optional `drops`: IDs of saved tabs that may go. When parking an older window would remove others from the context, nothing happens and the call fails with `savedTabsNotOpen`. `context.list` has them as `drops`. The same holds for `context.switch` and `context.archive` |
| `context.open` | `contextId` |
| `context.switch` | Destination `contextId`, optional source `windowId` (defaults to last focused window) |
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
