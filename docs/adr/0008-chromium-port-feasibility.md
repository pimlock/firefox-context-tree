# 0008. A Chromium port is feasible behind a browser adapter, with restart recovery by snapshot matching

## Status

Proposed – awaiting user review. This is the feasibility spike for issue #5. It changes no Firefox behaviour; the port itself is still open.

## Context

Context Tree is a Firefox MV2 extension. It ships unbuilt classic scripts (ADR 0003) and relies on Firefox-only APIs. The main one is `sessions.setTabValue`/`setWindowValue`: each tab carries its **Tab node** metadata and each window carries its **Context** ID (ADR 0007). Firefox keeps these values with the tab and the window across restarts and session restore.

Issue #5 asks whether a Chrome/Chromium version is practical, what it would cost, and above all whether tree and context metadata can survive a browser restart without session values.

### How this spike was checked

- Source inventory of `extension/`, `bridge/bridge.py` and `alfred/` (below).
- A prototype of the restart matching algorithm, `spikes/chromium/session-match.js`, a pure classic script with Node tests in `tests/test_spike_session_match.js`. Neither file is loaded by the Firefox extension.
- **Live test in Chromium.** Chrome for Testing 148.0.7778.96 (Playwright's build; branded Chrome 158 is installed too, but it ignores `--load-extension`) on macOS, headless, driven over the DevTools protocol:
  - The unchanged MV2 package did not load. Chromium registered no extension.
  - An MV3 copy made by `spikes/chromium/make-mv3-package.mjs` did load. That copy has a `browser = chrome` alias, `importScripts` of the manifest's background scripts in a service worker, `side_panel`, and `action`. The breakages it showed are marked **(live)** below.
  - Restart test: two windows with seven tabs, including a duplicate URL and a URL with a fragment. A snapshot was written to `storage.local`, then the browser was closed cleanly with `restore_on_startup = 1` and relaunched. **Every window ID and tab ID changed**, tab order and URLs came back intact, and `storage.local` survived. The prototype, run inside the restarted service worker, restored all 7 node IDs, all parents and both context bindings, with no ambiguity.
  - Reopening a closed window through `sessions.restore` also gave the window and its tabs new IDs.
  - `tabs.discard(tabId)` kept the tab ID.
- Not tested live: branded Chrome stable, a headed profile with lazy tab restore, crash recovery, Edge, Brave, a real native host registration for Chrome, and side panel interaction. These belong to phase 1 and phase 6 verification.

## Inventory of Firefox-specific call sites

"Same" means the call exists in Chromium with the same shape. Only differences are listed. Line numbers are at commit `8b49f27`.

### Manifest (`extension/manifest.json`)

| Key | Chromium | Notes |
| --- | --- | --- |
| `manifest_version: 2`, `background.scripts` | **Gap.** Chrome stable no longer runs MV2 ([timeline](https://developer.chrome.com/docs/extensions/develop/migrate/mv2-deprecation-timeline)). | MV3 `background.service_worker`. Classic scripts still load in manifest order through `importScripts` (live), so ADR 0003's module style survives. |
| `browser_specific_settings.gecko` (ID, `update_url`, `data_collection_permissions`) | Ignored | Chrome uses a `key` (stable unpacked ID) or the Web Store ID, and `minimum_chrome_version`. |
| `sidebar_action` | **Gap** → `side_panel.default_path` + `sidePanel` permission | See "Side panel". |
| `browser_action` (`default_area`, `browser_style`) | → `action` | `default_area` and `browser_style` have no equivalent. |
| `commands._execute_browser_action` | → `_execute_action` | `open-command-palette` stays. |
| `permissions: contextualIdentities` | **Gap** | Chrome warns about an unknown permission. Drop it from the Chromium manifest. |
| `permissions: sessions` | Same, but Chrome only has `getRecentlyClosed`, `restore`, `getDevices` | Chrome's install prompt describes it as "Read your browsing history on all your signed-in devices" (live). |
| `permissions: cookies` | Same, but containers don't exist | Only used through `cookieStoreId`. |
| `icons`: SVG | Chrome documents PNG icons; an SVG icon loaded unpacked (live) but is not shown reliably | Ship PNG renditions in the Chromium package. |
| `options_ui.open_in_tab` | Same | |

### Background scripts

| Site | Firefox API | Chromium equivalent or gap |
| --- | --- | --- |
| `tab-node-store.js:32` `readTabNode` | `sessions.getTabValue` | **Gap (live: "not a function").** Replace with the snapshot store (see "Persistence"). |
| `tab-node-store.js:56` `writeTabNode` | `sessions.setTabValue` | **Gap.** Same. |
| `background.js:58` `openWindows` | `sessions.getWindowValue` | **Gap (live: `window.list`, `context.list`, `context.bind`, `palette.tabs` all fail).** The window→context binding moves to the snapshot. |
| `background.js:218, 271, 295, 566` | `sessions.setWindowValue` / `removeWindowValue` | **Gap.** Same. |
| `background.js:387` `closeTabs`, `background.js:759` `recordTabUse` | `sessions.getWindowValue` | **Gap.** Same. |
| `review-access.js:138` `reviewTabs` | `sessions.getWindowValue` | **Gap.** Same. |
| `action-access.js:352` (action rollback) | `sessions.setWindowValue` | **Gap.** Same. |
| `background.js:236–237` `createContextTab` | `tabs.create({discarded: true, title})` | **Gap (live: "Unexpected property: 'discarded'").** See "Lazy reopen". |
| `background.js:239`, `import.js:87` | `tabs.create({cookieStoreId})` | **Gap (live: "Unexpected property: 'cookieStoreId'").** See "Containers". |
| `background.js:118, 204`, `action-access.js:43` | `tab.cookieStoreId`, default `"firefox-default"` | Undefined in Chromium. Snapshots must omit it, not write `"firefox-default"`. |
| `import.js:46–59` | `contextualIdentities.query/create` | **Gap.** See "Containers". |
| `background.js:415` `unloadTabs` | `tabs.discard([ids])` | **Different (live: "No matching signature").** Chromium takes one ID. Loop over the IDs. The ID is kept (live). |
| `background.js:128, 234, 617`, `contexts.js:471`, `sidebar.js:326` | `"about:newtab"` sentinel | Chromium reports new tabs as `chrome://newtab/` (live), so `canReopen` treats them as **Unsupported pages** today. The adapter must map the browser's new-tab URLs to the sentinel. |
| `background.js:131`, `sidebar.js:355` | `moz-extension:` allow-lists | Add `chrome-extension:` in the Chromium package (the adapter provides the extension scheme). |
| `background.js:448–465` | `sessions.getRecentlyClosed`, `sessions.restore` | Same, but `lastModified` is **seconds** in Chromium (live: `1796172116`) and milliseconds in Firefox. Normalise in the adapter. Results are capped at 25 (`MAX_SESSION_RESULTS`). |
| `background.js:81` | `tab.lastAccessed` | Same (live; Chrome 121+). |
| `background.js:686` `connectBridge` | `runtime.connectNative` | Same API. Host registration differs; see "Native messaging". |
| `background.js:776–785` | `commands.onCommand` + `browserAction.openPopup` | → `action.openPopup` (exists, live). Chrome restricts when it may be called (focused window, recent user action), so the command-palette shortcut must be verified headed. |
| `background.js:792–821` | `runtime.onMessage` returning a Promise | Worked in Chromium 148 (live: the sidebar received an error reply). Older Chromium needs `sendResponse` and `return true`. Pin `minimum_chrome_version` after a check on stable. |
| `background.js:9–13`, `action-access.js:10–11` | Module-level state in a persistent page | See "Service worker". |

### Pages

| Site | Firefox API | Chromium equivalent or gap |
| --- | --- | --- |
| `contexts.js:548` | `extension.getViews({type: "sidebar", windowId})` → `sidebar.selectedTabs()` | **Gap.** Chromium has no `sidebar` view type, and `extension.getViews` is undefined in the service worker (live). See "Side panel". |
| `sidebar.js:932` | `sidebarAction.setTitle({windowId})` | **Gap.** The side panel has no per-window title API. Drop it or show the **Context** name inside the panel only. |
| `sidebar.js:999` | `browserAction.openPopup({windowId})` | → `action.openPopup`. |
| `sidebar.js:1023` | `tabs.onUpdated.addListener(fn, filter)` | **Different (live: "This event does not support filters").** The existing fallback already handles this. Chromium pays for every `onUpdated` event in every window. |
| `options.js:39` | `commands.openShortcutSettings()` | **Gap (live: undefined).** Open `chrome://extensions/shortcuts` with `tabs.create`. |
| `options.js:9` | `commands.getAll`, `runtime.getPlatformInfo` | Same. |
| `contexts.js:54`, `search-preferences.js:8–13` | `bookmarks`, `permissions.request` | Same. The request needs a user gesture in both browsers. |
| `options.html:40, 76, 78, 191`, background error strings ("Firefox interrupted…", "approved in Firefox settings") | Copy that names Firefox | Needs a browser name from the adapter. |

### Already portable

`storage.local`/`storage.onChanged`, `tabs.query/get/update/move/remove/duplicate`, `windows.*`, `tabs.on*` events, `runtime.getURL/sendMessage/openOptionsPage`, `crypto.randomUUID`, `openerTabId`, and all of `tab-tree.js`, `move.js`/`undo.js` logic, analytics, review and action access logic. Most HTML/CSS is shared too.

## Persistence without session values

### What has to be recovered

Within one browser session Chromium keeps tab IDs stable, including through `tabs.discard` (live). A `storage.local` map keyed by native tab ID and window ID is therefore enough while the browser runs. The problem is every event that creates new IDs for a tab the user sees as the same tab:

1. browser restart with "Continue where you left off" (live: every ID changes),
2. reopening a closed window or tab (`sessions.restore`, Ctrl/Cmd+Shift+T; live: new IDs),
3. crash recovery,
4. restart without session restore. No windows come back.

### Candidate approaches

| Approach | Verdict |
| --- | --- |
| **A. Snapshot in `storage.local` matched on start (prototyped).** The background keeps, per window, the ordered list `{url, pinned, node}` plus the window's Context ID. It rewrites a window's entry (debounced, per-window storage keys) on tab create, remove, move, attach/detach, URL change and every Tab node write. On start it matches the previous snapshot to the restored windows by URL sequence. | **Chosen.** Works for restart and window reopen. Limits are documented below. |
| B. Key by `(window index, tab index)` only | Rejected. Any tab closed or moved between the last write and the restart shifts every later node. Window order after restore is not guaranteed. |
| C. Key by URL only, as a dictionary | Rejected. Duplicate URLs collide, and nothing binds windows. |
| D. Encode the node ID in the tab, e.g. a `#ct=<id>` fragment or a wrapper extension page | Rejected. It changes page URLs, breaks pages that use fragments, leaks IDs into history and sync, and does not cover existing tabs. |
| E. Inject a content script that keeps the ID in `sessionStorage` | Rejected. It needs host permissions on every site, misses restricted pages, discarded and lazily restored tabs, and only works after a page load. |
| F. Chromium tab groups as carriers | Rejected. Groups carry only a title and colour per group. Their IDs also change at restart. |

### The matching algorithm (`spikes/chromium/session-match.js`)

`matchRestoredSession(snapshot, liveWindows)` is pure. It returns window bindings, `tabId → node` pairs, unmatched snapshots and ambiguous windows.

1. **Pair windows one to one.** A cheap multiset bound skips pairs that cannot reach the threshold. The score is the number of exactly paired tabs divided by the larger tab count. A pair needs a score of at least 0.5 and at least one shared URL that is not a blank or new-tab page. Pairs are taken greedily by score. **A tie involving a still-free window on either side leaves both unmatched.** A missing context binding can be fixed by naming the window again, but a swapped one would let the next save overwrite the wrong **Saved context**.
2. **Pair tabs inside a window in three passes**, each over what is left:
   - (a) longest common subsequence of exact URLs, which keeps order so duplicate URLs pair in order;
   - (b) exact URL regardless of order, for tabs reordered after the last snapshot;
   - (c) URL without `#fragment`, in order, for in-page navigation the snapshot missed.
3. **Repair parents.** A paired tab gets its stored node. Its `parentId` becomes the **Nearest surviving ancestor** that was also paired, or `null`. Cycle repair stays in `windowTree`, as in Firefox.
4. Lazily restored tabs are matched by `pendingUrl` when `url` is empty.

Tests cover: unchanged windows with new IDs, duplicate URLs, reordered tabs, reordered duplicates (the known limit), lost tabs and parents, fragments, `pendingUrl`, windows below the threshold, blank-only windows, identical windows (ambiguous), competing windows, stored cycles, and a 10 × 300-tab run (about 150 ms in Node).

### Integration rules for the port (not prototyped)

- Keep the **previous** snapshot separate until matching finishes. A fresh write must not overwrite it first.
- Hold tree reads and writes behind a "restored" promise at start. Otherwise `windowTree` repairs the still-unmatched tabs by writing new IDs, which is the ADR 0007 session-restore risk, only worse. Run the matcher at `runtime.onStartup`, then again on `windows.onCreated` and a debounced `tabs.onCreated` for a short settle period, because Chromium can still be creating tabs when the worker starts. Matching must ignore snapshots and live tabs that were already claimed.
- On `windows.onRemoved`, move the window's snapshot into a bounded "recently closed windows" list. Match restored windows against it. When the extension itself restores a tab (`tab.closed.restore`), it knows the session ID and can attach the node exactly.
- Store the saved title in the node. Discarded tabs in Chromium have no title of their own (see "Lazy reopen").

### What survives in Chromium

| Event | Node ID, parent, folding, label, note, opening/last-use time | Window → Context binding |
| --- | --- | --- |
| Running session, including discard, move between windows, sleep | Yes (keyed by tab ID) | Yes (keyed by window ID) |
| Restart with session restore | Yes for every paired tab (live for a clean restart) | Yes when the window pairs unambiguously |
| Reopen closed window | Yes, matched against the closed-window list | Yes, same rule |
| Reopen a single closed tab by the user | Best effort: URL plus recency against recently closed nodes. Exact when the extension performs the restore. | n/a |
| Crash | As restart, minus changes made after the last debounced write | As restart |
| Restart without session restore | No live tabs. Open contexts already saved stay **Saved contexts**. The unmatched snapshot could be offered as a recovery source, which is a product decision. | No |
| Restore through sync or history, or reopening a URL by hand | No | No |

**Known limits** (Firefox has none of these):

- Two tabs with the same URL that swap places between the last write and the restart swap their nodes, so notes, labels and children move with the wrong copy (tested). URLs alone cannot tell them apart.
- A tab that changes URL (other than its fragment) after the last write loses its node. Writes on `tabs.onUpdated` URL changes keep that window to the debounce interval.
- Windows that share less than half of their tabs with their snapshot, windows that hold only blank or new-tab pages, and identical windows are not rebound. The user names them again; the **Saved context** itself is not lost.
- Write cost. Each change rewrites one window's entry, about 300 bytes per tab, so about 150 KB for a 500-tab window. Debounce the writes and request `unlimitedStorage` if quotas become a problem.

## Service worker (MV3)

- **In-memory caches (ADR 0007).** `tabNodeCache` becomes a projection of the snapshot store. At worker start it is filled with one `storage.local.get` instead of one IPC call per tab, and the "cache only after an accepted write" rule stays. Chromium has no other writer, so the ADR 0007 risks about Firefox replacing values after a read go away. The new risk is a worker killed between a storage write and the matching cache update. That is harmless because the cache is rebuilt from storage at the next start.
- **Serial queue (`pending`).** It is lost when the worker stops. The worker stays alive while extension events and API calls arrive (30 s idle timeout). A multi-step operation (park, switch, move, action batch) killed halfway behaves like a Firefox crash today: `recoverActions` already marks a running action batch as interrupted. Tree operations need the same "interrupted" guard if they start from a restarted worker. Operations must not rely on timers longer than the idle window.
- **`openingTimes`, `paletteRequests`, `revokedActionWindows`/`revokedActionPolicies`.** They are short-lived: 4 s for the palette, and the revocation sets only matter during a running action. Losing them on termination is acceptable, but every revocation must also be persisted, as it already is in `storage.local`. Re-check this in phase 3.
- **Native port.** In Chromium 105+, an open `connectNative` port keeps the worker alive. The current start-up sequence `serialize(recoverActions).then(connectBridge)` reconnects at each worker start, so with the CLI installed the worker effectively becomes persistent. Without the host, the connection fails within the 6 s timeout and the extension keeps working (live: "CLI host disconnected"). Every worker start then makes another failing attempt. The Chromium adapter should back off and remember the failure in `storage.session`.
- **Listener registration.** All listeners are registered synchronously at top level today. Keep it that way: MV3 only delivers wake-up events to listeners registered in the first turn.

## Side panel and selection sharing

- `sidebar.html` can be the `side_panel.default_path`. `windows.getCurrent()` works there, so one panel instance per window still knows its window. Chromium cannot open the panel from the toolbar action without dropping the action popup (`setPanelBehavior({openPanelOnActionClick})`). Open it with `sidePanel.open({windowId})` from a command or a palette command, which needs a user gesture (Chrome 116+).
- The palette reads selection through `extension.getViews({type: "sidebar"})`. Chromium cannot reach the panel's window object. **Proposal:** the panel mirrors its selection (`[{id, title, url}]`) to `storage.session` under `selection.<windowId>` on every change and clears it on unload. The palette reads that key. Unlike messaging, this needs no live panel at the moment of the read and has no "which panel answers" problem. Firefox keeps `getViews` behind the adapter, so its behaviour does not change.
- `sidebarAction.setTitle` has no equivalent. Show the **Context** name in the panel header only.

## Containers

Containers stay a Firefox capability. The Chromium package reports `containers: false`, and:

- Opening, switching to or importing a **Saved context** in which any tab has a non-default `cookieStoreId` is **rejected** with a message listing those tabs. An explicit per-context "open without containers" confirmation may come later, but containers are never dropped silently, because that would change login isolation.
- `importContext` (Sidebery) rejects container-dependent tabs on Chromium for the same reason.
- Chromium snapshots omit `cookieStoreId` instead of writing `"firefox-default"`.

## Native messaging and running both browsers

| Topic | Firefox today | Chromium |
| --- | --- | --- |
| Host manifest key | `allowed_extensions: ["context-tree@pimlock.github.io"]` | `allowed_origins: ["chrome-extension://<id>/"]`. The ID must be stable: a manifest `key` for unpacked builds, the store ID for releases. |
| Manifest directory (macOS) | `~/Library/Application Support/Mozilla/NativeMessagingHosts` | `…/Google/Chrome/NativeMessagingHosts`, `…/Chromium/…`, `…/Microsoft Edge/…`, `…/BraveSoftware/Brave-Browser/…` (Linux: `~/.config/<browser>/NativeMessagingHosts`). `install` is macOS/Firefox-only today. |
| Launch arguments | Manifest path and extension ID | The calling origin (plus `--parent-window` on Windows). The launcher runs `bridge.py host` without forwarding `"$@"`, and the `host` subparser accepts no extra arguments. Forward them and accept them, so the host knows which installation started it. |
| Worker lifetime | Persistent page | The port keeps the worker alive (see above). |

**Coexistence.** `bridge.py` uses one socket, `~/.context-tree/api.sock`, with an exclusive `flock`. With both browsers running, the second host fails with "Another Context Tree host is already running for this socket", so that browser has no CLI. **Proposal:**

- One endpoint directory per installation, `~/.context-tree/hosts/<browser>-<short hash of origin or extension ID>/`, holding `api.sock`, the lock and `review.token`. `REVIEW_TOKEN` is already derived from the socket path.
- A small index of live endpoints.
- CLI and Alfred targeting with `--browser firefox|chrome[:<profile>]`, plus the existing `CONTEXT_TREE_SOCKET`. With more than one live endpoint and no target, the CLI fails with a list of endpoints instead of guessing or fanning out.
- **Review grants** and action approvals already live in each browser's `storage.local`, and pairing tokens would live in each endpoint directory, so grants stay scoped to the installation that approved them. Nothing is shared across browsers.

## Adapter seam and packaging

**Adapter.** A classic script, `platform-firefox.js` or `platform-chromium.js`, is listed first in each package's background scripts (ADR 0003 style, no runtime browser sniffing). The pages that need it load it the same way. Its interface, kept narrow:

- `windowContext.get/set/remove(windowId)`;
- the Tab node backend behind `readTabNode`/`writeTabNode`. The Firefox backend is today's `sessions` calls. The Chromium backend is the snapshot store plus restart matching.
- `discardTabs(tabIds)`, `createSavedTab(node, options)` (lazy reopen), `newTabUrls` and `isNewTab(url)`, `extensionScheme`, `closedSessionTime(lastModified)`;
- `containers` (`supported`, `query`, `create`);
- `openPopup(windowId)`, `setPanelTitle`, `openShortcutSettings()`, `browserName`;
- `sidebarSelection.publish/read(windowId)`.

The Firefox adapter calls exactly what the code calls today, so moving the calls is a behaviour-neutral refactor that the existing tests (`tests/helpers/firefox.js`) cover. A `tests/helpers/chromium.js` fake (no `sessions` values, single-ID `discard`, seconds in `lastModified`, `chrome://newtab/`, no containers) runs the same action suites against the Chromium adapter.

**Lazy reopen.** Firefox creates **Saved context** tabs with `discarded: true` and a saved title. Chromium options, by live result:

- `tabs.discard` immediately after `tabs.create` succeeds with the same ID, but leaves `url: ""`, `pendingUrl` set and no title;
- discarding once the URL has committed works, but the title becomes the bare URL, and the page has started loading.

The recommended approach is to create inactive tabs, discard each one as soon as its URL commits, and show the stored title from the node (`label || savedTitle || tab.title`). It needs a headed check that activating such a tab loads the right URL, and that memory and network cost stay acceptable for large contexts.

**Packaging.**

- `extension/` stays the Firefox package, signed as-is.
- A small Node script, `scripts/package.mjs`, writes `dist/chromium/`: it copies `extension/`, writes the MV3 manifest from `extension/manifest.json` plus a Chromium overlay, writes `sw.js` (`importScripts` in manifest order), swaps the adapter, and adds PNG icons. `spikes/chromium/make-mv3-package.mjs` is the throwaway version of this.
- This is a copy-and-generate step, not a bundler. ADR 0003's decision (classic scripts in manifest order, no ES modules, no bundler) still holds in both browsers, so it does **not** need superseding. The port should add an ADR that amends 0003's "no build step" context for the Chromium package only.

**CI.**

- `scripts/test.sh` gains a `chromium` check: build `dist/chromium` and validate its manifest.
- The JS suite runs the action tests against both fakes.
- Python tests cover the per-endpoint socket, the host argument forwarding and `install --browser`.
- An optional smoke job loads `dist/chromium` in Chrome for Testing headless and asserts that the service worker starts without exceptions. It would also run the restart/matching probe used in this spike.
- `web-ext lint` stays Firefox-only.

## Effort estimate

For one developer who knows the codebase. Ranges include tests and docs.

| Phase | Scope | Days |
| --- | --- | --- |
| 1. Persistence proof | Snapshot store + matcher wired into a Chromium-only build. Headed Chrome stable restart, crash, closed-window and lazy-restore checks with 100–500 tabs. **Go/no-go gate.** | 4–6 |
| 2. Adapter seam | Firefox adapter extracted with no behaviour change. Chromium fake harness. | 3–4 |
| 3. Background port | Service worker start-up, store backend, `discard`, lazy reopen, new-tab mapping, closed-session time, interrupted-operation guard, bridge back-off | 4–6 |
| 4. UI port | Side panel, selection via `storage.session`, popup and command palette opening, shortcut settings, browser-neutral copy, PNG icons | 2–4 |
| 5. Containers policy | Reject or confirm on open, switch and import. Tests. | 1–2 |
| 6. Native host and CLI | `install --browser`, per-installation endpoints, CLI and Alfred targeting, argument forwarding, both browsers at once | 3–5 |
| 7. Packaging, CI, release | `scripts/package.mjs`, CI jobs, Web Store listing or self-hosted CRX policy, live matrix in both browsers (restart/restore, park/reopen, moves, unload, sidebar selection, CLI approval/receipt) | 3–5 |
| **Total** | | **20–32** |

## Decision

**Conditional go.**

- The main risk is solved well enough to continue. On a live Chromium restart the snapshot matcher restored every node, every parent and every context binding, and the remaining loss cases are explicit and testable. The rest is adapter work with known equivalents, except for the documented gaps (containers, per-window panel title, `getViews`).
- Start with phase 1 and stop if headed Chrome stable shows a different restore behaviour, for example lazily restored tabs without `url`/`pendingUrl` at worker start, or tabs created long after `onStartup`, that the settle period cannot absorb.
- Firefox keeps its session-value storage. The Chromium limits above apply only to the Chromium package.

## Alternatives considered

- **A namespace alias (`webextension-polyfill` or `browser = chrome`) without an adapter.** Rejected. The spike loaded with an alias, and every tree, window and context request failed on missing `sessions` value methods. An alias cannot supply missing APIs.
- **A second codebase, or a fork, for Chromium.** Rejected. Tree rules, contexts, notes, approvals and the bridge protocol are shared, and they would drift apart.
- **An MV3 Firefox package for both browsers.** Not needed now. Firefox MV2 remains supported, and Firefox MV3 still differs in `sidebar_action` and in background type (event page, not service worker). Revisit if Firefox deprecates MV2.
- **Storing metadata only by tab ID and accepting loss at every restart.** Rejected. Trees, notes and context bindings would disappear at every restart, which is the core of the product.
- **Approaches B–F for persistence.** Rejected above.

## Consequences

- No Firefox runtime change in this spike. `spikes/chromium/` is outside `extension/` and is not referenced by `manifest.json`, so `web-ext lint` and signing ignore it. `tests/test_spike_session_match.js` runs in the normal JS suite, so the prototype stays correct until the port adopts or deletes it.
- Chromium users would get weaker guarantees than Firefox users: same-URL tabs that swap places can swap nodes, and some windows need to be named again after a restart. The port must document this in the README.
- The bridge needs per-installation endpoints before both browsers can run the CLI at the same time. That change also helps several Firefox profiles, which hit the same lock today.
- Follow-ups for the port: the amending ADR for packaging (ADR 0003), an ADR for the Chromium Tab node backend (extending ADR 0007), and a glossary entry for **Session snapshot** if the term is adopted.
