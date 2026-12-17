# Chrome build (spike)

The Firefox extension in `extension/` also runs in Chrome. The Chrome version is built from the same files and is not
a fork. `chrome/build.mjs` writes `dist/chrome` with these changes:

- **Manifest V3** (`chromeManifest`): the background becomes a service worker (`background-sw.js`) that loads the same
  classic scripts with `importScripts`. `sidebar_action` becomes `side_panel` and `browser_action` becomes `action`.
  The icons are rendered to PNG with `rsvg-convert`, because Chrome does not accept SVG icons. A public `key` fixes the
  extension ID to `dlnnjcldaipfcbliieliajbkgbbkhfpb`, which the native host allows.
- **`compat.js`** runs before every other script, in each page and in the worker. It defines `browser` on top of
  `chrome` and fills these gaps:

  | Firefox | Chrome stand-in |
  | --- | --- |
  | `sessions.get/setWindowValue`, `get/setTabValue` | `storage.session`, checked against live IDs and cleared on close |
  | `runtime.onMessage` returning a promise | `sendResponse`; a rejection becomes an error for the sender |
  | `port.error` on native disconnect | copied from `runtime.lastError` |
  | `sidebarAction.toggle` | `sidePanel.open` for the page's window (it can only open the panel) |
  | `browserAction.setPopup({windowId})` | `action.setPopup` applied globally for the moment the palette opens |
  | `_execute_sidebar_action` shortcut | a `toggle-sidebar` command (Ctrl+Shift+S, Control+Shift+S on macOS) that opens the side panel |
  | `commands.getAll` | Chrome's `_execute_action` and `toggle-sidebar` reported under their Firefox names |
  | `extension.getViews({type: "sidebar"})` | the `sidebar.html` view whose window matches |
  | `tabs.create({discarded, title, cookieStoreId})` | those properties are dropped |
  | `tabs.onUpdated` filter, `tabs.discard([ids])` | filtered and looped in the shim |
  | `contextualIdentities`, `forgetClosedTab/Window` | no-ops |

The extension's own code changed in only one way, a bug that Chrome exposed. Chrome's storage gives objects back with
their keys in alphabetical order. The stale-snapshot checks in `api-v3.js` and `action-access.js` compared stored
snapshots with `JSON.stringify`, so every approved CLI or agent action was rejected as stale. Both checks now ignore
key order, and `tests/helpers/firefox.js` gained `sortsStoredKeys` to test this. The native host (`native-rs`) also
recognizes Chrome's launch arguments (`chrome-extension://<id>/`).

## Testing

```sh
tests/chrome/run.sh                                   # every scenario, in Chromium in a Linux container
tests/chrome/run.sh tests/chrome/scenarios/lifecycle.mjs
```

`tests/chrome/image` contains Debian's Chromium, Xvfb, openbox and a `context-tree` binary built from this checkout.
Chromium runs headed, so the real side panel, the action popup and the manifest shortcuts all work. The image uses
Chromium because Google Chrome has no arm64 Linux build. On macOS, Docker runs on colima. Screenshots and
`report.json` files go to `tests/chrome/artifacts/`.

`tests/chrome/chrome.mjs` provides the same `ctx` as the Firefox harness, so Firefox scenarios run unchanged. It also
adds `screen()` (a capture of the whole X screen), `xkey()` (real key presses), `findPage()` and
`stopServiceWorker()`. A scenario can export `launchOptions = {attachWorker: false}` to keep DevTools off the worker.
DevTools attached to the worker stops Chrome from restarting it.

| Scenario | Covers |
| --- | --- |
| `firefox-smoke` | sidebar rename, filter keyboard, palette search, light/dark |
| `firefox-park-context` | park from palette and sidebar, name step, Park & switch |
| `firefox-palette-tab-results` | tab results, closed branches, sound rows |
| `firefox-bridge-v3` | native messaging: pair, read, apply with approval, auto-approval, open parked, Alfred |
| `sidebar-tree` | opener nesting, row click, close, real side panel from the palette |
| `sidebar-shortcut` | real Ctrl+Shift+S opens the side panel; Settings and the palette show the keys |
| `lifecycle` | binding survives a worker restart, real Ctrl+Shift+, opens the popup, park and reopen |

## Known gaps

- **Restarts and Reopen Closed Window lose context bindings.** `storage.session` empties when Chrome quits, and
  reopened windows get new IDs, so open contexts come back as unnamed windows. Firefox keeps these values. A real port
  needs to match windows to contexts by their tabs on startup and on `sessions.onChanged`.
- **Tabs reopen loaded.** Chrome cannot create a discarded tab, so reopening a large context loads every tab. One
  option is to discard each tab after it is created, which may change its ID.
- **The side panel cannot be closed or retitled from the extension.** Toggle sidebar only opens it, and
  `setTitle` is a no-op.
- **Firefox wording:** Settings says "Preferences for using Context Tree in Firefox". The placeholder for extension
  pages says Firefox cannot reopen them, but Chrome can, so a reopened context shows this placeholder for its
  `sidebar.html` tab. The pairing hint from `context-tree pair` also names Firefox.
- **`context-tree setup` registers only Firefox.** The tests write Chrome's host manifest (`allowed_origins`) by hand.
  Each Chrome-family browser needs its own manifest location.
- **No containers.** `cookieStoreId` is absent, and Sidebery imports drop container assignments.
- **Distribution:** the Chrome Web Store assigns its own key and ID. The host would have to allow that ID, and the
  `key` here would have to be replaced.
- When the native host is installed, its port keeps the worker alive, so most users never hit worker restarts. Without
  the host, Chrome stops the worker after 30 s idle, and the in-memory caches are rebuilt on the next event.
  `lifecycle` covers this case, but long idle periods mid-operation are not tested.
