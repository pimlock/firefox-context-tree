# Approved Actions & Automation

> Propose exact batches of tab moves, closures, note edits, or reparenting for explicit Firefox approval.

Local CLI clients and AI agents can propose exact batches of tab operations for you to inspect and approve inside Firefox. Existing read-only grants remain strictly read-only.

Ensure the native messaging host is up to date with `uv run bridge/bridge.py install` and reload the extension in Firefox.

## Propose and approve a batch

Write a JSON array containing the operations. For example, to move every tab and branch from one named context to another:

```json
[
  {
    "type": "move",
    "source": "Hosting and previews",
    "destination": "Documentation",
    "all": true
  }
]
```

1. Submit the proposal:
   ```sh
   uv run bridge/bridge.py propose /path/to/plan.json
   ```
2. Run **Approve action** from the command palette, or open **Context Tree Settings → Security → Write access** from the palette. Settings opens in its own window, so it does not change the tabs in the request.
3. Compare the verification code with the CLI output and inspect each operation and its exact tab list.
4. Click **Approve this batch once**.
5. Execute the approved batch using the ID returned by `propose`:
   ```sh
   uv run bridge/bridge.py execute REQUEST_ID
   ```
6. After a timeout or interruption, inspect the receipt with:
   ```sh
   uv run bridge/bridge.py action-status REQUEST_ID
   ```

The approval panel only shows requests awaiting approval. Requests disappear after approval, rejection, or expiry, while their execution state and receipts remain available.

## Operation schema

Each object in the JSON array requires `type`:

| Operation | Required fields | Optional fields |
| --- | --- | --- |
| `move` | `source`, `destination`, and either `all: true` or `tabIds` | `includeDescendants` |
| `close` | `context` and either `all: true` or `tabIds` | `includeDescendants` |
| `note` | `context`, `tabId`, `note` | — |
| `reparent` | `context`, `tabId`, `parentId` | — |

- **Context references** accept exact context names or stable context IDs.
- **Tab references** require stable Context Tree node IDs (not native Firefox tab IDs), as returned by `bridge.py review`. Reading the IDs of tabs in saved contexts needs [**Allow reading saved contexts**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-62/integrations/cli-and-read-only.md#managing-scope-and-revoking-access).
- `parentId: null` makes a tab a top-level root.
- `note` replaces the full note; `""` clears it.
- `includeDescendants` defaults to `false`. Moving all tabs preserves parent links. Closing a parent preserves unselected children and attaches them to the nearest surviving ancestor.
- Limits: one outstanding pending request at a time, and at most **100 operations** per batch.
- Changes within or between parked contexts update their saved trees directly and leave them parked. Moves involving an open context may temporarily open and re-park a saved context. Empty source contexts remain saved with no tabs and their windows close.

## Expiry, snapshots, and receipts

- Pending requests expire after **10 minutes**; approval starts a fresh **10-minute** execution window.
- Before approval and again before execution, Firefox verifies affected context names, open windows, tab order, URLs, parents, notes, folding, pins, labels, and containers. If anything changed, reject the request and propose a fresh batch. Switching the active tab or changing a page title does not invalidate approval.
- The Settings window is not part of any context. Settings opened from Firefox's Add-ons Manager is an ordinary tab, so it counts as a change if you open it in an affected context after the request. Close the tabs you added and run **Approve action**.
- Each approved batch executes **at most once**. Repeating `execute` returns the existing receipt without re-running mutations.
- Batches do not roll back automatically. If execution fails or Firefox restarts mid-batch, the receipt reports verified completed steps and warns that the current step may have partially completed. Inspect contexts before proposing follow-up operations.
- The CLI stores per-request credentials in owner-only `~/.context-tree/action-REQUEST_ID.token` files; Firefox stores credential digests and keeps the latest 50 receipts. Do not copy tokens into logs, prompts, or source control.

## Automatic approvals

### Five-minute approval window

For bulk work, choose **Approve any actions for 5 minutes** under **Write access → Automatic approvals** in Settings (works even before any CLI request).

- Authorizes any local client with socket access to perform supported actions across all named contexts for a fixed 5-minute deadline (never auto-extended).
- `propose` returns `state: "approved"` and `approvalMode: "window"`. Clients still generate a fresh per-request credential and call `execute`. Snapshot checks, single-execution rules, and event logging still apply.
- Click **Stop automatic approval** to revoke early. Expiry or revocation stops remaining steps after the current operation finishes (completed steps stay in place).

### Disable approval prompts (persistent)

Settings also offers **Approve all automatically** (off by default). When enabled, supported action batches from any local client with socket access are authorized automatically across all current and future named contexts (including parked contexts) with no expiry, persisting across restarts until switched off.

> **Caution**
>
> Any local program running as your OS user with socket access can move or close tabs, replace notes, or reparent trees without confirmation while this mode is enabled. Closures may lose unsaved work, removing parked tabs may have no restore path, and rollback is not guaranteed.

This mode does **not** expose page contents, cookies, passwords, arbitrary JS/shell execution, unrestricted internal APIs, or extra read-only access. Only Firefox Settings can toggle it; disabling it invalidates waiting requests and stops subsequent steps of a running batch after the current operation finishes.

## Event log and analytics

- **Action event log** (open from the command palette or **Security → Write access**): lists approved actions newest first with operation summaries, timestamps, approval mode, completed step counts, and errors, covering the current request and the latest 50 previous requests.
- **Action analytics** (open from Settings, the command palette, or the event log): shows daily counts and most-used actions over the last 7 or 30 calendar days, stored locally in your Firefox profile.
