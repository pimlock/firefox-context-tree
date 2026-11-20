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

Use the command palette to switch contexts, move the active tab, or search by tab title, URL, or note. Matching tabs show a note preview. Search all contexts includes saved contexts. Selecting one of their tabs reopens that context and focuses the tab.

**Recent tabs** lists previously used tabs across open and saved contexts, newest first. **Undo close branch** restores the latest branch with reopenable pages closed through Context Tree to its original context and position. It recreates tabs from their saved URLs and tree metadata. Firefox navigation history and drafts are outside that restore.

**Search recently closed tabs** filters up to 50 entries from Firefox’s recently closed tab list. Pick a tab to restore its back and forward history. Firefox decides which tabs it retains.

Right-click a tab and choose **Add note** or **Edit note**. For the active tab, use **Add note to the current tab** in the command palette. Click a tab's note icon to show or hide the note beneath its row. Save an empty note to clear it. Notes stay with tabs when you move them or park and reopen their context.

Click **Settings** to see both shortcuts. Use **Edit in Firefox** to change them, **Clear shortcut** to disable one, or **Reset to default** to restore it.

Links opened in new tabs appear under their opener when Firefox exposes that relationship. Use the branch arrow to fold the tree. Right-click a row to move the tab or its branch to another named context. Use **Select** to move, close, or copy several tabs. Context Tree transfers the live tabs and opens a parked destination in the background. Drag a tab to the top or bottom edge of another row to place it before or after that branch. Drop in the middle to make it a child. Its children move with it. Closing a collapsed branch closes its parent and all descendants. Right-click any parent and choose **Close branch** to close the entire branch. The sidebar can also save, close and reopen a named context while Firefox is running.

Right-click and choose **Unload tab** to free page memory while keeping the tab in its branch. Select multiple rows to unload them together. Unloaded tabs have a crescent marker and load when you select them. Firefox keeps the active tab loaded.

The sidebar shows a tab's age when Context Tree recorded its opening. Hover over the row for the exact date and time. Moving, unloading, and reopening a saved context preserve the recorded time. Older tabs without a recorded opening time have no age badge.

## Import one Sidebery window

Start the test profile and connect the CLI. Then run the importer against a `bw` archive directory or a copy of a Firefox session file.

```sh
uv run bridge/sidebery.py /path/to/context-archive --topic "Work and planning"
uv run bridge/sidebery.py /path/to/sessionstore.jsonlz4 --window 2 --name "Research"
```

The importer reads the selected window’s tabs, Sidebery parent links and folding, pin state, container assignment, and selected tab. Sidebery group pages become Context Tree group pages. The import creates a parked context. Select it in the sidebar and click **Open separately**, or use `context.open` with the returned ID.

A `bw` archive uses its accompanying `containers.json`. For a standalone session file, pass the source profile’s `containers.json` with `--containers` when the window uses containers. The importer matches container name, color, and icon in the destination. Pass `--create-containers` to create missing identities. It imports container assignments, so log in again where the destination profile needs a session.

Use `--output /path/to/import.json` to convert without opening or changing Firefox. The output contains private tab URLs and titles. The importer reads Firefox’s saved session data. Sidebery’s standalone snapshot JSON is a different format.

## API and CLI on macOS

Run `uv run bridge/bridge.py install` to register the native messaging host. In the Firefox test profile, click **Connect CLI**. Connect only one Firefox instance at a time. The sidebar reports whether Firefox reached the host.

If the CLI cannot connect after an update, re-run the installer and click **Connect CLI** again. The installer records an absolute Python interpreter so Firefox can start the host without a shell configured by a version manager.

```sh
uv run bridge/bridge.py call window.list
uv run bridge/bridge.py call context.list
uv run bridge/bridge.py call tree.get '{"windowId":3}'
uv run bridge/bridge.py call context.switch '{"windowId":3,"contextId":"destination-id"}'
```

`window.list` returns live Firefox window IDs. `context.list` returns stable context IDs and the current window ID, if any. `tree.get` returns stable node IDs and parent IDs. Use the IDs returned by your browser.

The request is a versioned JSON object. Send one newline-terminated request per connection to `~/.context-tree/api.sock`. The response contains either `{"ok":true,"result":...}` or `{"ok":false,"error":"..."}`. The Unix socket has mode `0600` in a directory with mode `0700`. Firefox starts the host through native messaging and permits only the Context Tree extension ID. Processes running as your macOS user can access the full local API, including tab notes and actions that close windows.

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

The Firefox Contexts workflow calls the same local API as the CLI. Keep Firefox running, load Context Tree, and click **Connect CLI**.

- Type `bw` to find a named context. Press **Return** to open or focus it. Press **Tab** to browse its tabs, then **Return** to focus a tab.
- Type `bwt` to search tab titles, URLs, and notes across open and saved contexts. Press **Return** to open the matching tab.
- Type `bws` to save and park the last focused Firefox context while opening another named context. Focus the context you want to park before opening Alfred.

Alfred lists contexts known to Context Tree. Import an older Firefox archive with the Sidebery importer above to make its contexts available.

## What a saved window contains

The extension saves URLs, parent links, order, folding, pins, container IDs, and the selected tab. Opening a parked context recreates its tabs. It does not preserve back/forward history, scroll position, unsaved forms, native tab groups, or split views. The starter accepts HTTP and HTTPS pages, blank pages, the normal new-tab page, and top-level extension pages such as OneTab. Reopen extension pages in the same Firefox profile with the owning extension installed. Save in-page drafts before parking a window.

Switching opens the destination before closing the source. If Firefox cannot recreate the target window, the source stays open. The extension saves the source tree and checks for visible tab changes before closing it.

## Design references

Sidebery stores tree metadata in Firefox’s session values and maps those stable parent links back to live tabs. Its snapshots recreate tabs from portable records. Session Flow keeps a separate tree of open and parked windows. These implementations informed the design. The source here is new. [Sidebery tree restore](https://github.com/mbnuqw/sidebery/blob/v5.6.1/src/services/tabs.fg.ts#L597-L629) · [Session Flow window actions](https://github.com/PaxIgnis/SessionFlow/blob/v0.2.0/src/services/background-tree-window-actions.ts#L472-L655) · [Firefox native messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)

## Importer tests

```sh
PYTHONPATH=bridge uv run --with lz4==4.4.5 python -m unittest discover -s tests
```

The tests use synthetic Firefox session records. Keep real browser archives and converted files outside the repository.
