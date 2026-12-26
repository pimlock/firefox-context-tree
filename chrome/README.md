# Chrome build (experimental)

The Firefox extension in `extension/` also runs in Chrome. The Chrome version is built from the same files and is not
a fork. `chrome/build.mjs` writes `dist/chrome` with these changes:

- **Manifest V3** (`chromeManifest`): the background becomes a service worker (`background-sw.js`) that loads the same
  classic scripts with `importScripts`. `sidebar_action` becomes `side_panel` and `browser_action` becomes `action`.
  The icons are rendered to PNG with `rsvg-convert`, because Chrome does not accept SVG icons. A public `key` fixes the
  extension ID to `dlnnjcldaipfcbliieliajbkgbbkhfpb`, which the native host allows.
- **`host-commands.js` and `messages.json`** replace the extension's install help for the native host: the install
  script, `setup` and `doctor` with the running browser's `--browser`, its manifest folder, and texts that do not name
  Firefox (see [Native host](#native-host)). `messages.json` also replaces the other texts that name
  Firefox. The build puts its English errors into `errors.js` too, for the command and tools.
- **`keep-keyboard.js`** does nothing after a close. Chrome never says which tab was current before, so a close can't be told from any other switch.
- **`menu-keys.js`** replaces the table of keys that Firefox's menus take, so Settings shows no hint about them, and the palette shows every key.
- **`site-icons.js`** also shows icons at web addresses. Chrome gives no others, so unlike in Firefox, showing one can ask the site for it.
- **`compat.js`** runs before every other script, in each page and in the worker. It defines `browser` on top of
  `chrome` and fills these gaps:

  | Firefox | Chrome stand-in |
  | --- | --- |
  | `sessions.get/setWindowValue`, `get/setTabValue` | `storage.session`, checked against live IDs and cleared on close |
  | `runtime.onMessage` returning a promise | `sendResponse`; a rejection becomes an error for the sender |
  | `port.error` on native disconnect | copied from `runtime.lastError`; Chrome's "not found" and "forbidden" become Firefox's one message for both |
  | `sidebarAction.toggle` | `sidePanel.open` for the page's window (it can only open the panel) |
  | `browserAction.setPopup({windowId})` | `action.setPopup` applied globally for the moment the palette opens |
  | `_execute_sidebar_action` shortcut | a `toggle-sidebar` command (Alt+Shift+S, Control+Command+S on macOS) that opens the side panel |
  | `previous-tab` shortcut (Alt+U, Control+Command+U on macOS) | no suggested key, since Chrome takes at most four; Settings says that the user can set one |
  | `commands.getAll` | Chrome's `_execute_action` and `toggle-sidebar` reported under their Firefox names |
  | `extension.getViews({type: "sidebar"})` | the `sidebar.html` view whose window matches |
  | `tabs.create({discarded, title, cookieStoreId})` | those properties are dropped |
  | a new tab (Ctrl+T) has no opener | its opener is left out, so it is not a child tab; Settings' place for new tabs works |
  | `tabs.duplicate` with `index` and `active` | duplicated, then unpinned, moved, and the viewed tab shown again |
  | `tabs.onUpdated` filter, `tabs.discard([ids])` | filtered and looped in the shim |
  | `tabs.move` keeps a split view together | none: `splitViewId` is hidden, so split tabs move one by one, have no icon, and Chrome separates them |
  | `sessions.getRecentlyClosed` | capped at Chrome's 25 entries; `lastModified` converted from seconds to milliseconds, `lastAccessed` and blank tabs left out; the worker notes in which window each tab closed |
  | `sessions.restore` of a tab whose window is gone | Chrome picks any window; the shim moves the tab to the one that asked |
  | tab group IDs that survive a restart | none: a group's note is lost when Chrome restarts, unless its context was parked |
  | `contextualIdentities`, `forgetClosedTab/Window` | no-ops |
  | `runtime.getBrowserInfo` | none, so Getting started leaves out the step about Firefox's own tab bar |

The extension's own code changed in only one way, a bug that Chrome exposed. Chrome's storage gives objects back with
their keys in alphabetical order. The stale-snapshot checks in `api-v3.js` and `action-access.js` compared stored
snapshots with `JSON.stringify`, so every approved CLI or agent action was rejected as stale. Both checks now ignore
key order, and `tests/helpers/firefox.js` gained `sortsStoredKeys` to test this. The native host (`native-rs`) also
recognizes Chrome's launch arguments (`chrome-extension://<id>/`).

## Native host

Install the command as [the docs describe](../docs/src/content/docs/integrations/cli-and-read-only.mdx), then register
it with your browser and pair. Settings shows the command for the browser it runs in:

```sh
context-tree setup --browser chrome     # Google Chrome
context-tree setup --browser chromium   # Chromium
```

On Linux, Settings gives the install script the browser too, so that it registers only that one:

```sh
curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh -s -- --browser chrome   # or chromium
```

After the install script, use `~/.local/bin/context-tree`. If the command rejects `--browser`, it is older than the
option: update it, or build it from this checkout with `cargo build --release` in `native-rs/`.

Without `--browser`, `setup` and `doctor` mean Firefox. Each browser reads
[its own folder](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host-location),
so each has its own value, and `setup` writes only the file of the browser you name:

| | macOS | Linux |
| --- | --- | --- |
| Google Chrome | `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/context_tree.json` | `~/.config/google-chrome/NativeMessagingHosts/context_tree.json` |
| Chromium | `~/Library/Application Support/Chromium/NativeMessagingHosts/context_tree.json` | `~/.config/chromium/NativeMessagingHosts/context_tree.json` |

On Linux, `CHROME_CONFIG_HOME` or `XDG_CONFIG_HOME` replaces `~/.config`, as it does for the browser.

Run `setup` again to repair the registration, add `--remove` to remove it, and use
`context-tree doctor --browser chrome` (or `chromium`) to check it. A manifest you wrote by hand is replaced if it
starts a program named `context-tree`; `setup` leaves one that starts anything else, such as a wrapper script.

## Keeping Firefox unaffected

Firefox ships `extension/` as it is, with no build step. The Chrome build only reads it, and everything Chrome-specific
lives in `chrome/` and `tests/chrome/`. Firefox's own checks enforce this:

- `tests/test_firefox_source.js` (in `scripts/test.sh js`) fails if anything in `extension/` calls `chrome.*`, loads
  `compat.js` or `background-sw.js`, or holds files only the Chrome build adds, or if the manifest stops being
  Firefox's Manifest V2.
- `scripts/test.sh lint` builds the add-on with `web-ext build` and fails unless the package holds exactly the files
  git tracks in `extension/`.

The Chrome checks run apart from Firefox's: `scripts/test.sh` runs them only when asked, and CI runs them in their own
workflow, `.github/workflows/chrome.yml`, so a Chrome failure never fails Firefox's CI.

## Testing

```sh
scripts/test.sh chrome                                # unit tests for build.mjs and compat.js, then a build
scripts/test.sh chrome-e2e                            # every scenario, in Chromium in a Linux container
node tests/e2e/vm.mjs run --browser chrome lifecycle  # one scenario: a name from tests/chrome/scenarios, or a path
```

`node chrome/build.mjs --out DIR` replaces DIR, so it refuses a folder that is neither empty nor an earlier build.

The scenarios run in the same place and by the same rules as
[the Firefox ones](../CONTRIBUTING.md#end-to-end-checks-in-real-firefox): on macOS in the Colima VM `ct-test`, never on
the Mac itself, in a container of their own with this checkout, uncommitted changes included. Firefox and Chrome runs
share the two places for a browser, so a run that says `Waiting` continues by itself. `--out DIR` and `--repeat N` work
as for Firefox; `--jobs`, `--extension`, `--locale` and `--pref` don't.

`tests/chrome/image` contains Debian's Chromium, Xvfb and openbox. Chromium runs headed, so the real side panel, the
action popup and the manifest shortcuts all work. The image uses Chromium because Google Chrome has no arm64 Linux
build. The first run builds it, which takes about a minute and 1.6 GB of the VM's disk. `node tests/e2e/vm.mjs clean`
also removes its old versions. Screenshots and `report.json` files go to `tests/chrome/artifacts/`.

`tests/chrome/chrome.mjs` provides the same `ctx` as the Firefox harness, so Firefox scenarios run unchanged. It also
adds `screen()` (a capture of the whole X screen), `xkey()` (real key presses), `findPage()`,
`stopServiceWorker()` and `restart()`. A scenario can export `launchOptions = {attachWorker: false}` to keep DevTools off the worker.
DevTools attached to the worker stops Chrome from restarting it.

| Scenario | Covers |
| --- | --- |
| `firefox-smoke` | sidebar rename, filter keyboard, palette search, light/dark |
| `firefox-park-context` | park from palette and sidebar, name step, Switch |
| `firefox-palette-tab-results` | tab results, closed branches, sound rows |
| `firefox-undo-keeps-history` | Ctrl+Z after closing one tab: history, name, note, place and group come back |
| `firefox-reopen-keeps-page` | Ctrl+Z brings a tab back with its typed text and scroll position, and it does not count as viewed |
| `firefox-bridge-v3` | native messaging: pair, read, apply with approval, auto-approval, open parked, Alfred |
| `host-not-found` | Settings' help when Chrome finds no host, or one that does not allow the extension, and when the host fails; when the extension is too old for the host, it names Chrome's extensions page; `setup --browser chromium` connects it, and `doctor` names Chromium |
| `sidebar-tree` | opener nesting, row click, close, real side panel from the palette |
| `new-tab` | Ctrl+T opens a top-level tab, a link a child; Settings' place for new tabs, also after a worker stop |
| `duplicate-tab` | Duplicate tab from the sidebar and the palette: after the branch, unpinned, in the group, and a selection |
| `reopen-closed-tab` | Reopen closed tab from the sidebar and the palette brings back the last closed tab, at its place |
| `reopen-own-window` | Reopen closed tab leaves tabs of another open window alone, also when tabs of both closed at once |
| `reopen-after-opening` | after a saved context was opened, Reopen closed tab skips the blank tab that its window started with |
| `reopen-after-restart` | a closed tab whose window is gone comes back in the window that asked, also as its saved tab with its note |
| `firefox-own-addresses` | an imported context opens any address of the extension's own pages; Space and Enter then use no control that it names |
| `reopen-own-pages` | a reopened context opens Settings and a group page again, not the placeholder |
| `sidebar-shortcut` | real Alt+Shift+S opens the side panel; Settings and the palette show the keys |
| `lifecycle` | binding survives a worker restart, real Alt+K opens the popup, park and reopen |

## Limitations

### Data

- **Restarts and Reopen Closed Window lose window and tab values.** `storage.session` empties when Chrome quits, and
  reopened windows and tabs get new IDs. Besides each window's context binding, the tab values hold every tab's stable
  ID, parent, fold state, label, note and opened time. So after a restart, open contexts come back as unnamed windows
  with a flat tree and without their notes. Parked contexts are not affected: they live in `storage.local`. Firefox
  keeps these values. A real port needs to persist them and match windows and tabs again by their URLs on startup and
  on `sessions.onChanged`.
- **No containers.** `cookieStoreId` is absent, the container icons and commands do not show, and Sidebery imports drop container assignments.
- **Recently closed holds at most 25 entries,** Chrome's limit, so undo and closed branches reach less far back than
  in Firefox.
- **Reopen closed tab can skip a tab.** Chrome does not say in which window a tab closed, so the worker notes it. When a
  tab closes in the same moment as another window, or as a tab of another window that Chrome does not list as closed,
  nobody can tell whose it was. A new-tab page is such a tab, but the worker leaves out those that it saw open. While any
  of the windows the tab may be from is open, the command skips it and brings back an older one; the palette's search
  still finds it. A tab whose window is gone, for example after a restart, can be reopened in every window, after that
  window's own tabs. It goes to the window that asked, and is saved in that window's context. The reopened tab is always shown, also when it was not the current one as it closed.
- **A reopened tab is a new tab.** It gets a new ID, so its name, note and place in the tree are lost. Only a tab that is
  still saved in the window's context gets them back: the extension finds it by its address and title, if exactly one such
  saved tab isn't open. When the title has changed since, the context has the tab twice. Chrome's own Ctrl+Shift+T looks
  for no saved tab.
- **Closed items cannot be forgotten.** `forgetClosedTab/Window` do nothing, so the approval popup and branches that
  were undone stay in Chrome's recently closed list and its History menu.
- **Pages that failed to load are not marked.** Context Tree knows them by the icon of Firefox's error pages, and Chrome's have
  none. The tab shows Chrome's title, and tools don't get `failed`.

### Windows, panel and palette

- **Tabs reopen loaded.** Chrome cannot create a discarded tab, so reopening a large context loads every tab. One
  option is to discard each tab after it is created, which may change its ID.
- **An address opened with Alt+Enter makes a child tab.** Chrome reports it like a link opened from the page.
- **Copies show for a moment.** Chrome shows every copy that Duplicate tab makes, so of several, the earlier ones flash
  by and count as just viewed.
- **The side panel cannot be closed or retitled from the extension.** Toggle sidebar and its shortcut only open it,
  and `setTitle` is a no-op, so the panel's title never shows the context's name.
- **Toggle sidebar may do nothing right after a page opens.** A page learns its window ID asynchronously, and
  `sidePanel.open` must run inside the key press or click, so it cannot wait for it.
- **The palette popup is set for all windows at once.** Chrome sets the action popup per tab or globally, not per
  window, so opening the palette in two windows at the same moment can show the wrong scope in one of them.

### Wording and setup

- **Every browser is called Chrome** in the pages, also Chromium. The command and the MCP server name the browser that
  runs the host. Texts about what only Firefox has stay in `extension/_locales` and never show here;
  `tests/chrome/test_wording.mjs` lists them, and fails when any other text names Firefox.
- **Only Context Tree's own extension pages are reopened,** such as Settings. Those of other extensions show the
  placeholder. Chrome would open and run them, and their addresses are the same for everyone, so an imported context could
  start something in another extension. In Firefox each installation has a random address.
- **`--browser` knows only the stable Google Chrome and Chromium.** Other Chrome channels, Chrome for Testing and other
  browsers built on Chromium read other folders. Settings shows Google Chrome's command there; copy the file it writes to
  the browser's own `NativeMessagingHosts` folder.
- **One native host at a time.** Firefox's and Chrome's hosts share `~/.context-tree/api.sock` and its lock, so only
  the browser that starts first gets the CLI. The other's bridge reports that another host is running. Setting
  `CONTEXT_TREE_SOCKET` in a wrapper script for one of them keeps them apart; `setup` cannot do this yet.
- **The native host allows one extension ID,** the unpacked build's `dlnnjcldaipfcbliieliajbkgbbkhfpb`.

### Distribution

- **Chrome Web Store:** the store assigns its own key and ID. The host would have to allow that ID, and the `key`
  here would have to be removed from the store build. The manifest's `version` and `author` have not been checked
  against the store's rules.
- **Unpinned build inputs:** `rsvg-convert` comes from the system, and the test image uses floating Debian and Rust
  tags.

### Not yet verified

- **Tab IDs across discards.** If Chrome replaces a tab when it discards it, as Memory Saver may, values stored under
  the old ID are lost. Nothing listens to `tabs.onReplaced`.
- **Service worker idle.** When the native host is installed, its port keeps the worker alive, so most users never
  hit worker restarts. Without the host, Chrome stops the worker after 30 s idle, and the in-memory caches are
  rebuilt on the next event. `lifecycle` covers this case. Timers that wait for approvals or deadlines do not survive
  a worker stop; long idle periods mid-operation are not tested.
- **macOS shortcut labels.** The palette and Settings show shortcuts as Chrome reports them; this was checked only on
  Linux.
