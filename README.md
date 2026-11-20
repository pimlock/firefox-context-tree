# Context Tree

A standalone Firefox extension for tree tabs and named windows. The sidebar and a macOS command-line client use the same versioned API.

## Try it in a test profile

1. Create a separate Firefox profile at `about:profiles` and launch it.
2. Open `about:debugging#/runtime/this-firefox` in that profile.
3. Click **Load Temporary Add-on**. Select `extension/manifest.json`.
4. Close the debugging tab. Open **Context Tree** from Firefox’s sidebar menu.
5. Name the current window. Open a second window and name it too.
6. Expand **Contexts**, then select the other window to save and switch.

A temporary add-on runs for the current Firefox process. Use a test profile until the extension has a signed build and a tested migration. The extension has its own storage. Importing a window adds a parked context to that storage.

Links opened in new tabs appear under their opener when Firefox exposes that relationship. Use the branch arrow to fold the tree. You can reparent a tab through the API. The sidebar can also save, close and reopen a named context while Firefox is running.

## Import one Sidebery window

Start the test profile and connect the CLI. Then run the importer against a `bw` archive directory or a copy of a Firefox session file.

```sh
uv run bridge/sidebery.py /path/to/context-archive --topic "Work and planning"
uv run bridge/sidebery.py /path/to/sessionstore.jsonlz4 --window 2 --name "Research"
```

The importer reads the selected window’s tabs, Sidebery parent links and folding, pin state, container assignment, and selected tab. Sidebery group pages become Context Tree group pages. The import creates a parked context. Select it in the sidebar or use `context.open` with the returned ID.

A `bw` archive uses its accompanying `containers.json`. For a standalone session file, pass the source profile’s `containers.json` with `--containers` when the window uses containers. The importer matches container name, color, and icon in the destination. Pass `--create-containers` to create missing identities. It imports container assignments, so log in again where the destination profile needs a session.

Use `--output /path/to/import.json` to convert without opening or changing Firefox. The output contains private tab URLs and titles. The importer reads Firefox’s saved session data. Sidebery’s standalone snapshot JSON is a different format.

## API and CLI on macOS

Run `uv run bridge/bridge.py install` to register the native messaging host. In the Firefox test profile, click **Connect CLI**. Connect only one Firefox instance at a time.

```sh
uv run bridge/bridge.py call window.list
uv run bridge/bridge.py call context.list
uv run bridge/bridge.py call tree.get '{"windowId":3}'
uv run bridge/bridge.py call context.switch '{"windowId":3,"contextId":"destination-id"}'
```

`window.list` returns live Firefox window IDs. `context.list` returns stable context IDs and the current window ID, if any. `tree.get` returns stable node IDs and parent IDs. Use the IDs returned by your browser.

The request is a versioned JSON object. Send one newline-terminated request per connection to `~/.context-tree/api.sock`. The response contains either `{"ok":true,"result":...}` or `{"ok":false,"error":"..."}`. The socket is private to your macOS account. Firefox starts the host through native messaging.

| Method | Parameters |
| --- | --- |
| `window.list`, `context.list` | None |
| `context.get` | `contextId` |
| `context.import` | `name`, `tabs`, optional `containers` and `createContainers` |
| `context.bind` | `windowId`, `name` |
| `context.save`, `context.park`, `tree.get` | `windowId` |
| `context.open` | `contextId` |
| `context.switch` | Source `windowId`, destination `contextId` |
| `tab.open` | `windowId`, `url`, optional `parentId` and `active` |
| `tab.focus` | `windowId`, `tabId` |
| `tab.fold` | `windowId`, `tabId`, `folded` |
| `tab.reparent` | `windowId`, `tabId`, `parentId` or `null` |

## What a saved window contains

The extension saves URLs, parent links, order, folding, pins, container IDs, and the selected tab. Opening a parked context recreates its tabs. It does not preserve back/forward history, scroll position, unsaved forms, native tab groups, or split views. The starter accepts HTTP and HTTPS pages, blank pages, and the normal new-tab page. Save in-page drafts before parking a window.

Switching opens the destination before closing the source. If Firefox cannot recreate the target window, the source stays open. The extension saves the source tree and checks for visible tab changes before closing it.

## Design references

Sidebery stores tree metadata in Firefox’s session values and maps those stable parent links back to live tabs. Its snapshots recreate tabs from portable records. Session Flow keeps a separate tree of open and parked windows. These implementations informed the design. The source here is new. [Sidebery tree restore](https://github.com/mbnuqw/sidebery/blob/v5.6.1/src/services/tabs.fg.ts#L597-L629) · [Session Flow window actions](https://github.com/PaxIgnis/SessionFlow/blob/v0.2.0/src/services/background-tree-window-actions.ts#L472-L655) · [Firefox native messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)

## Importer tests

```sh
PYTHONPATH=bridge uv run --with lz4==4.4.5 python -m unittest discover -s tests
```

The tests use synthetic Firefox session records. Keep real browser archives and converted files outside the repository.
