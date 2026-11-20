# Context Tree

A standalone Firefox extension for tree tabs and named windows. The sidebar and a macOS command-line client use the same versioned API.

## Try it in a test profile

1. Create a separate Firefox profile at `about:profiles` and launch it.
2. Open `about:debugging#/runtime/this-firefox` in that profile.
3. Click **Load Temporary Add-on**. Select `extension/manifest.json`.
4. Close the debugging tab. Open **Context Tree** from Firefox’s sidebar menu.
5. Enter a name for the current window and click **Save**. Do the same for a second window.
6. Click **Contexts** in the sidebar or use the **Contexts** icon in the Firefox toolbar. Type to filter contexts by name. Select an open context to focus its window. Select a saved context to show **Open separately** and **Save & replace**. **Save & replace** saves and closes your current named context while opening the selected one.

A temporary add-on runs for the current Firefox process. Use a test profile until the extension has a signed build and a tested migration. The extension has its own storage. Importing a window adds a parked context to that storage.

**Save** saves the tabs under the name you entered and leaves the window open. Edit the name and save again to rename the context. **Save and close** saves the name and tabs, then parks the window. Reopen it from the **Contexts** panel. If Firefox cannot reopen a page, Context Tree saves the other tabs and shows a warning. **Save and close** and **Save & replace** leave skipped tabs open in the source window. If every tab is unsupported, Context Tree keeps the previous saved copy.

Press **Command+Shift+.** on macOS or **Ctrl+Shift+.** elsewhere to open Contexts. Press **Command+Shift+P** on macOS or **Ctrl+Shift+,** elsewhere to open the command palette. You can also click **Commands** in the Contexts panel. If Firefox still uses **Command+Shift+P** for a private window, assign another key in **Settings**.

Use the command palette to switch contexts, move the active tab, or search by tab title, URL, or note. Matching tabs show a note preview. Commands you choose most often rise to the top. The context picker shows the current window first, followed by recently used contexts. Search all contexts includes saved contexts. Selecting one of their tabs reopens that context and focuses the tab.

**Recent tabs** lists previously used tabs across open and saved contexts, newest first. **Undo close branch** restores the latest branch with reopenable pages closed through Context Tree to its original context and position. It recreates tabs from their saved URLs and tree metadata. Firefox navigation history and drafts are outside that restore.

**Search recently closed tabs** filters up to 50 entries from Firefox’s recently closed tab list. Pick a tab to restore its back and forward history. Firefox decides which tabs it retains.

Right-click a tab and choose **Add note** or **Edit note**. For the active tab, use **Add note to the current tab** in the command palette. Click a tab's note icon to show or hide the note beneath its row. Save an empty note to clear it. Notes stay with tabs when you move them or park and reopen their context.

Click **Settings** to see both shortcuts. Use **Edit in Firefox** to change them, **Clear shortcut** to disable one, or **Reset to default** to restore it.

Links opened in new tabs appear under their opener when Firefox exposes that relationship. Use the branch arrow to fold the tree. Right-click a row to move the tab or its branch to another named context. Use **Select** to move, close, or copy several tabs. Context Tree transfers the live tabs and opens a parked destination in the background. Drag a tab to the top or bottom edge of another row to place it before or after that branch. Drop in the middle to make it a child. Its children move with it. Closing a collapsed branch closes its parent and all descendants. Right-click any parent and choose **Close branch** to close the entire branch. The sidebar can also save, close and reopen a named context while Firefox is running.

Right-click and choose **Unload tab** to free page memory while keeping the tab in its branch. Select multiple rows to unload them together. Unloaded tabs have a crescent marker and load when you select them. Firefox keeps the active tab loaded.

The sidebar shows a tab's age when Context Tree recorded its opening. Hover over the row for the exact date and time. Moving, unloading, and reopening a saved context preserve the recorded time. Older tabs without a recorded opening time have no age badge.

## Import one Sidebery window

Prepare a private import file from a `bw` archive directory or a copy of a Firefox session file.

```sh
uv run bridge/sidebery.py /path/to/context-archive --topic "Work and planning" --output /private/tmp/work-context.json
uv run bridge/sidebery.py /path/to/sessionstore.jsonlz4 --window 2 --name "Research" --output /private/tmp/research-context.json
```

The importer reads the selected window’s tabs, Sidebery parent links and folding, pin state, container assignment, and selected tab. Sidebery group pages become Context Tree group pages. The converter prepares an import payload. Installing it as a parked context requires the internal `context.import` method. The read-only review bridge does not accept imports.

A `bw` archive uses its accompanying `containers.json`. For a standalone session file, pass the source profile’s `containers.json` with `--containers` when the window uses containers. The importer matches container name, color, and icon in the destination. Pass `--create-containers` to create missing identities. It imports container assignments, so log in again where the destination profile needs a session.

Use `--output /path/to/import.json` to convert without opening or changing Firefox. The output contains private tab URLs and titles. The importer reads Firefox’s saved session data. Sidebery’s standalone snapshot JSON is a different format.

## Pair the scheduled review on macOS

1. Run `uv run bridge/bridge.py install` to update the native messaging host.
2. Reload Context Tree in Firefox. Click **Connect CLI** in the sidebar if the host is disconnected.
3. Run `uv run bridge/bridge.py pair-review`. Compare the displayed code in **Context Tree Settings → Scheduled review access**.
4. Select the work contexts and click **Approve read-only access**. Optionally include the issue numbers from `work#22`-style tags in tab notes.
5. Run `uv run bridge/bridge.py review` to read the open tabs in the approved contexts.

Use **Save access** to edit the scope or **Revoke access** to invalidate the credential. Pair again after revoking or when rotating the credential. The credential is an owner-only file at `~/.context-tree/review.token`. Keep it out of source control, logs, and prompts.

Select **Allow all contexts** to include all current and future named contexts. This hides the individual context choices. Clear it to choose specific contexts, using **Select all** or **Deselect all** as needed. **Select all** selects the current list only. Existing grants keep their selected contexts until you save a different scope. Both modes read open tabs only.

The review returns open HTTP and HTTPS tabs from the selected named contexts. It omits URL credentials, query strings and fragments, and full notes. Its credential cannot approve or execute changes. The socket rejects unrestricted API calls, even if a caller bypasses the CLI. The host requires the matching Firefox protocol before it starts listening.

## Approve a one-time action

Update the host with `uv run bridge/bridge.py install`, then reload the extension in Firefox. Existing scheduled review grants remain read-only.

Write a JSON array containing the requested operations. This example moves every tab and branch from one named context to another:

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

1. Run `uv run bridge/bridge.py propose /path/to/plan.json`.
2. Open **Context Tree Settings → One-time actions**.
3. Compare the code with the CLI output. Inspect each operation and its tab list.
4. Click **Approve this batch once**.
5. Run `uv run bridge/bridge.py execute REQUEST_ID`, using the ID from the proposal.
6. Use `uv run bridge/bridge.py action-status REQUEST_ID` to check the receipt after a timeout or interruption.

The command palette's **Approve action** command opens the one-time action section directly. Inspect the batch there before clicking its approval button.

The approval panel shows only requests awaiting approval. Requests disappear after approval, rejection, or expiry. Their execution state and CLI receipts remain available.

Requests expire after ten minutes. Approval starts a fresh ten-minute execution window. Firefox checks the affected context names, open windows, tab order, URLs, parents, notes, folding, pins, labels, and containers before approval and execution. If these values differ, reject the request and propose a fresh batch. Switching the active tab or changing a page title does not invalidate approval.

Firefox permits one execution attempt for each approved batch. Repeating `execute` returns its receipt without running the batch again. Firefox saves the started state before making changes. If execution fails or Firefox restarts, the receipt identifies verified completed steps and warns that the current step may have partially completed. Inspect the contexts before proposing replacement operations. Batches do not provide automatic rollback.

| Operation | Required fields | Optional fields |
| --- | --- | --- |
| `move` | `source`, `destination`, and either `all: true` or `tabIds` | `includeDescendants` |
| `close` | `context` and either `all: true` or `tabIds` | `includeDescendants` |
| `note` | `context`, `tabId`, `note` | None |
| `reparent` | `context`, `tabId`, `parentId` | None |

Each operation also requires `type`. Context references accept exact names or stable IDs. Tab references require stable Context Tree IDs. Set `parentId` to `null` to make a tab a root. `note` replaces the complete note; an empty string clears it. Descendant selection defaults to false. Moving all tabs preserves their parent links. Closing a parent preserves unselected children and attaches them to the nearest surviving ancestor.

The Firefox approval panel shows exact selected tabs, replacement notes, and parent changes. It permits one outstanding request and at most 100 operations per batch. Large requests must be split into smaller batches. Changes between parked contexts update their saved trees. Moves involving an open context can temporarily open parked contexts, then park them again. Empty source contexts remain saved with no tabs; their windows close.

The CLI keeps each request's credential in an owner-only `~/.context-tree/action-REQUEST_ID.token` file. Firefox stores its digest and retains the latest 50 previous receipts. Do not copy credentials into logs, prompts, or source control. Approval is available only through Firefox settings; neither the action token nor the scheduled review token can approve a request.

## Internal Firefox API

These methods are available to Context Tree's own Firefox pages.

| Method | Parameters |
| --- | --- |
| `window.list`, `context.list` | None |
| `context.get` | `contextId` |
| `context.import` | `name`, `tabs`, optional `containers` and `createContainers` |
| `context.bind` | `windowId`, `name` |
| `context.save`, `tree.get` | `windowId` |
| `context.save-preview` | `windowId`. Returns a warning if the save would skip tabs. |
| `context.park` | `windowId`, optional `name` to name or rename the context |
| `context.open` | `contextId` |
| `context.switch` | Destination `contextId`, optional source `windowId`. Defaults to the last focused Firefox window. |
| `palette.tabs` | `windowId`, optional `all`, `recent`, and `includeNotes` |
| `tab.closed.list` | None |
| `tab.closed.restore` | `sessionId` from `tab.closed.list` |
| `branch.undo` | None |
| `tab.note.get` | `tabId` and `windowId` or `contextId` |
| `tab.note.set` | `tabId`, `note` (empty string clears it), and `windowId` or `contextId` |
| `tab.open` | `windowId`, `url`, optional `parentId` and `active` |
| `tab.move` | Source `windowId`, destination `contextId`, `tabIds`, optional `includeDescendants` |
| `tab.unload` | `windowId`, `tabIds` |
| `tab.close` | `windowId`, `tabIds`, optional `includeFoldedBranches` or `includeDescendants` |
| `tab.focus` | `windowId`, `tabId` |
| `tab.fold` | `windowId`, `tabId`, `folded` |
| `tab.place` | `windowId`, `tabId`, `targetId`, `position` (`before`, `after`, or `inside`) |
| `tab.reparent` | `windowId`, `tabId`, `parentId` or `null` |

For an agent workflow, see the [manage-context-tree skill](.agents/skills/manage-context-tree/SKILL.md).

## Alfred

The previous Alfred workflow used unrestricted local access. The review socket rejects those requests. Use the Firefox sidebar and command palette for context actions and note search.

## What a saved window contains

The extension saves URLs, parent links, order, folding, pins, container IDs, and the selected tab. Opening a parked context recreates its tabs. It does not preserve back/forward history, scroll position, unsaved forms, native tab groups, or split views. The starter accepts HTTP and HTTPS pages, blank pages, the normal new-tab page, and top-level extension pages such as OneTab. Reopen extension pages in the same Firefox profile with the owning extension installed. Save in-page drafts before parking a window.

Switching opens the destination before closing the source. If Firefox cannot recreate the target window, the source stays open. The extension saves the source tree and checks for visible tab changes before closing it.

## Design references

Sidebery stores tree metadata in Firefox’s session values and maps those stable parent links back to live tabs. Its snapshots recreate tabs from portable records. Session Flow keeps a separate tree of open and parked windows. These implementations informed the design. The source here is new. [Sidebery tree restore](https://github.com/mbnuqw/sidebery/blob/v5.6.1/src/services/tabs.fg.ts#L597-L629) · [Session Flow window actions](https://github.com/PaxIgnis/SessionFlow/blob/v0.2.0/src/services/background-tree-window-actions.ts#L472-L655) · [Firefox native messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)

## Tests

```sh
PYTHONPATH=bridge uv run --with lz4==4.4.5 python -m unittest discover -s tests
node --test tests/*.js
```

The tests use synthetic Firefox session records and a simulated WebExtensions browser. They cover approval boundaries, stale requests, replay, partial failures, and moves between open and parked contexts. They do not launch Firefox. Keep real browser archives and converted files outside the repository.
