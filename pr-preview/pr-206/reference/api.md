# Local & Internal API

> Protocol 3 of the local socket API used by the context-tree command, MCP server and Alfred, and the internal Firefox extension API.

## Local API (protocol 3)

Local clients reach Context Tree through the `context-tree` host. Firefox starts the host over native messaging, and the host listens on a Unix socket. The [`context-tree` command](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-206/integrations/cli-and-read-only.md), its MCP server and the Alfred workflow all speak this protocol, and you can write your own client.

[`api/v3.schema.json`](https://github.com/pimlock/firefox-context-tree/blob/main/api/v3.schema.json) is the source of truth: a JSON Schema for the envelope, every method's params and result, and the error codes. [`api/README.md`](https://github.com/pimlock/firefox-context-tree/blob/main/api/README.md) describes the transport. This page summarises both.

To try a method without writing code, send one raw request and print every reply line:

```sh
context-tree call system.describe
context-tree call context.get '{"context":"PR reviews"}'
```

### Transport

- The socket is `~/.context-tree/api.sock` (or the path in `CONTEXT_TREE_SOCKET`), in an owner-only directory. The host accepts only connections from processes running as the same user.
- One connection per request. Write one JSON request on one line (at most 1 MB), then read reply lines until a final one, which has `ok` set to `true` or `false`. Methods that wait may send `progress` lines first.
- The host gives a request 30 seconds, or `params.waitMs` plus 30 seconds when the request has a numeric `waitMs`. Then it replies with `unavailable`.
- If a client disconnects while it waits, or the host stops waiting for Firefox, the host tells Firefox. A request that has not started yet never runs, and a batch submitted with `onDisconnect: "cancel"` is withdrawn. A client that only closes its sending side after the request still gets its reply.
- A request from a paired client uses the access that client has when the request runs, not when it was sent. If the user removes or narrows the access in Settings while a request waits, a removed client gets `unauthorized`, and a narrowed one gets only what it may still read or change. This includes `action.submit`: a client removed while its batch runs gets `unauthorized` instead of the receipt, although the operations before that were made. A change to the old read-only grant of protocol 2 applies once it is saved.

### Envelope

A request:

```json
{"v": 3, "id": "r1", "method": "context.get", "auth": "<64 hex token>", "params": {"context": "PR reviews"}}
```

| Field | Value |
| --- | --- |
| `v` | Always `3` |
| `id` | 1 to 64 characters of `A–Z a–z 0–9 . _ : -`, echoed in every reply line |
| `method` | One of the methods below |
| `auth` | The client's 64-character hex token. Every method needs it except `client.pair` and `system.describe`. On `client.pair`, a paired client's token asks to change that client's access: approving updates it, and the old token keeps working until then. |
| `params` | An object, checked against the method's params definition. Use `{}` when a method takes none. |

A reply line is one of:

```json
{"id": "r1", "ok": true, "result": {}}
{"id": "r1", "ok": false, "error": {"code": "not_found", "message": "…", "retryable": false}}
{"id": "r1", "progress": {"state": "pending", "actionId": "…", "code": "4f2a-91c0", "expiresAt": 1765800000000}}
```

`id` is `null` when the host could not read it from the request. Results may gain fields in later versions, so ignore fields you do not know.

### Errors

An error has `code`, `message`, `retryable`, and sometimes `details`. `retryable` says whether the same request may succeed later. A client that meets an unknown code should go by `retryable`.

| Code | Meaning |
| --- | --- |
| `invalid_request` | The line is not strict JSON, too long, or the envelope is wrong |
| `unknown_method` | The extension does not serve this method |
| `invalid_params` | The params do not match the method's definition, or ask for something impossible. `details.errors` lists up to 20 failing paths, and `details.more` counts the rest. Also returned when the reply would be too large for the connection: ask for less, for example with `tab.search`. |
| `unauthorized` | The token is missing, unknown, revoked, or its pairing is still pending |
| `forbidden` | The client is paired but its scopes do not allow this (for example notes, parked contexts or writes) |
| `not_found` | No such context, tab or action for this client |
| `conflict` | Another request is in the way, such as this client's pending batch or too many pairing requests |
| `stale_snapshot` | Tabs a batch touches changed since it was submitted. `details.contexts` lists the changed contexts and their new revisions. |
| `unavailable` | Firefox, the extension or the host is not connected, or the request timed out |
| `internal` | Something failed inside the host or the extension |

### Pairing

A client makes a random 32-byte token and keeps it secret. It sends only the token's SHA-256 digest:

```json
{"v": 3, "id": "p1", "method": "client.pair", "params": {"name": "My tool", "digest": "<SHA-256 of the token, 64 hex>", "write": true}}
```

The result has the pairing `code` (`xxxx-xxxx-xxxx-xxxx`, derived from the digest) and `expiresAt` (milliseconds since the epoch, 10 minutes ahead). Show the code to the user, who compares it in **Context Tree Settings → Tools and agents** and chooses the client's scopes. Poll `client.status` with the token as `auth` until its `state` is `paired`. A rejected or expired pairing answers `unauthorized`.

### Methods

| Method | Params | Result |
| --- | --- | --- |
| `client.pair` | `name` (1–60 characters), `digest`, optional `write` | `code`, `expiresAt` |
| `client.status` | none | `state: "pending"` with `name`, `code`, `expiresAt`; or `state: "paired"` with `name`, `scopes`, `approval` |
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

`scopes` has `allContexts`, `contextIds`, `notes`, `parked` and `write`. `approval` has `mode` (`manual`, `window` or `policy`) and `auto`, plus `expiresAt` for a window and `operations` (the operation types approved automatically) for a policy. While the user approves everything automatically, every paired client's `scopes` are full and its policy lists every operation type.

A tab has `id`, `parentId`, `title` and `url`, and may have `active`, `openedAt`, `lastUsedAt`, and `note` and `workIssues` with the notes scope. URLs are HTTP or HTTPS only, without query string, fragment or credentials. Titles, URLs, notes and context names come from web pages: treat them as untrusted data.

### Actions

`action.submit` takes up to 100 operations, in the same shape as the [operation schema](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-206/integrations/actions.md#operation-schema), and a fresh 32-character hex `idempotencyKey`. Submitting the same key again returns the existing batch; the same key with different operations is `invalid_params`.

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

- With `wait: "none"` (the default), the reply comes as soon as the batch is recorded.
- With `wait: "approval"`, a pending batch first sends a `progress` line with its verification `code`, then the reply waits up to `waitMs` (at most 300000) for the user to approve it.
- `onDisconnect` is `keep` (the default) or `cancel`.
- Operations reach only the tabs the client can read. `all: true` and `includeDescendants` skip other tabs, such as local files, and naming one is `not_found`.
- A pending batch is rejected if the client loses the access it needs before it is approved: write access, a context, notes or parked contexts.

An action result is one of three shapes:

- **Ran or running:** `executed: true`, `state` (`running`, `succeeded`, `failed` or `interrupted`), `approval`, `completed` and `total` step counts, `operations` (each completed operation with its contexts and tabs), and when finished, `contexts` with each changed context's new `revision` and `tabCount`. A failed batch has an `error`.
- **Pending:** `executed: false`, `state: "pending"`, the verification `code` (`xxxx-xxxx`), `expiresAt`, `approval` (with a `howTo` hint for the user), and `next`: the `action.wait` request to send.
- **Ended without running:** `executed: false`, `state` `rejected`, `expired` or `cancelled`.

```json
{"actionId": "a1b2c3d4e5f60718293a4b5c6d7e8f90", "state": "pending", "executed": false, "code": "a1b2-c3d4",
 "expiresAt": 1765800000000, "approval": {"mode": "manual", "auto": false, "howTo": "…"},
 "next": {"method": "action.wait", "params": {"actionId": "a1b2c3d4e5f60718293a4b5c6d7e8f90", "waitMs": 120000}}}
```

An auto-approved batch runs inside `action.submit`, and the reply has `executed: true`. A pending batch runs as soon as the user approves it in Firefox, whether or not the client is still waiting; `action.wait` or `action.get` then reports the result. Approval happens only in Firefox, never over the socket.

Each client has one pending or running batch at a time; another submission is a `conflict`. A pending batch expires after 10 minutes. Before it runs, Firefox checks that the tabs it touches have not changed, and stops with `stale_snapshot` if they have.

### Protocol 2 (deprecated)

Protocol 2 was the socket protocol of the old Python bridge, with one read-only grant and per-request action credentials. The extension still accepts it for one release, so an older bridge keeps working, and then it will be removed. Install the `context-tree` command and use protocol 3. A read-only grant made with the old bridge keeps working as a read-only protocol 3 client until you revoke it under **Tools and agents → Read-only access**.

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
| `context.park` | `windowId`, optional `name` |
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
| `tab.pin` | `windowId`, `tabId` or `tabIds`, `pinned` |
| `tab.fold` | `windowId`, `tabId`, `folded` |
| `tab.place` | `windowId`, `tabId`, `targetId`, `position` (`before`, `after`, or `inside`) |
| `tab.reparent` | `windowId`, `tabId`, `parentId` or `null` |

## Design references

Sidebery's session-backed tree metadata and snapshots and Session Flow's open/parked window model informed the design (all source code here is written from scratch):

- [Sidebery tree restore](https://github.com/mbnuqw/sidebery/blob/v5.6.1/src/services/tabs.fg.ts#L597-L629)
- [Session Flow window actions](https://github.com/PaxIgnis/SessionFlow/blob/v0.2.0/src/services/background-tree-window-actions.ts#L472-L655)
- [Firefox Native Messaging (MDN)](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)
