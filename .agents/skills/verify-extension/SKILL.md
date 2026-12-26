---
name: verify-extension
description: Drives the Context Tree extension in a real Firefox (headless, fresh profile, in a Linux VM) to prove a change works as a user sees it, and captures screenshots and console errors as evidence. Use when verifying a feature or bug fix end to end, reviewing a PR, reproducing a UI bug, or whenever someone asks "does it actually work / how does it look".
---

# Verify the extension in real Firefox

Unit tests run the scripts in a Node `vm` with a simulated `browser`. They cannot show layout, focus,
keyboard flow, dialogs, or real WebExtension API behavior. This skill does. A change is not verified
until a scenario has run against real Firefox and you have **looked at the screenshots**.

Use this headless harness by default. Also use the `explore-in-desktop` skill for drag and drop, and when the
behavior depends on Firefox around the page: real presses of `manifest.json` shortcuts, the real toolbar popup
or sidebar panel, tooltips, native dialogs, or Firefox's own menus.

## The lever: `tests/e2e/vm.mjs`

```sh
node tests/e2e/vm.mjs doctor                   # what is missing; then Firefox starts and the extension loads
node tests/e2e/vm.mjs run path/to/scenario.mjs --out DIR   # run a scenario, write PNGs + report.json
node tests/e2e/vm.mjs run smoke your-tabs      # committed scenarios, by name
node tests/e2e/vm.mjs run --all --out DIR      # every committed scenario, each in DIR/<name>; about 12 minutes
node tests/e2e/vm.mjs shot sidebar.html --out DIR          # quick look at one page
node tests/e2e/vm.mjs baseline --out DIR       # extract origin/main's extension/ for a before/after run
node tests/e2e/vm.mjs clean                    # the VM's disk is full: remove old images of the harness, Chrome and the desktop
node tests/e2e/vm.mjs run --browser chrome --all           # the Chrome build's scenarios (tests/chrome/scenarios), in Chromium
scripts/test.sh e2e                            # committed smoke scenario
```

**Firefox runs only in the Linux VM, never on the Mac**: many launches make macOS hang. `vm.mjs` starts the VM when needed
and needs no `npm ci` or `cargo build` in the checkout. It runs the checkout it is in, with uncommitted changes, in a
container of its own, so several worktrees can use it at once. At most two runs have a browser at the same time, over all
of them; a run that says `Waiting` continues by itself. `drive.mjs` is what runs inside the container. It refuses to run
on macOS; don't look for a way around that.

A run marked `????` is **unknown**: the kernel ended a process of its browser because the memory ran out, so neither a pass
nor a failure says anything. Run it again. A container gets at most 3.5 GB for each job, and a run needs up to 1.3 GB; one
that hits the limit twice is a finding of its own. In a scenario, quit a Firefox that you started yourself with
`Services.startup.quit`, not with Puppeteer's `browser.close()`, which starts a process for every unloaded tab.

| Option | Use |
| --- | --- |
| `--extension DIR` | Load another checkout's `extension/` (a PR worktree, or a `baseline` dir). `report.json` records which folder was loaded — check it. |
| `--locale pl` | Render another locale. Headless Firefox is en-US only, so the harness swaps that locale's messages in as the default. |
| `--pref KEY=VALUE` | Extra Firefox pref, repeatable (values parsed as JSON when possible). |
| `--repeat N` | Run each scenario N times, for one that fails now and then. Each run gets `<name>-<n>`. |
| `--jobs N` | Run up to 2 scenarios at once. Timing is less steady, and other checkouts wait longer. |

Default output is `tests/e2e/artifacts/<scenario>/` (gitignored). `report.json` holds `ok`, `error`, `consoleErrors`, and
the `steps` you logged with `ctx.log`.

Each run launches Firefox with a fresh temporary profile, installs `extension/` as a temporary add-on
over WebDriver BiDi, and pins its UUID. It also registers this checkout's `context-tree` binary, which `vm.mjs` builds
when `native-rs/` changed, in a temporary home with its own socket.

### What the VM can't show

It is Firefox on Linux, so it can't show macOS shortcuts and key names (Command, Option), macOS fonts, focus rules, menus
or dialogs. The interface font there is Inter, close to GNOME's; text has other widths on a Mac. When a change depends
on one of these, write "not verified on macOS" and what exactly, in the PR and the report. `--pref
general.platform.override=MacIntel` shows the pages' texts and key names for macOS, but not how macOS behaves.

## Writing a scenario

A scenario is an ES module whose default export receives `ctx` (see `tests/e2e/firefox.mjs`):

| `ctx.` | What it does |
| --- | --- |
| `openTab(url)` | New web tab in the current window. |
| `pageUrl(title)` | URL of a local http page titled `title`. Use it for every fake tab: `data:` tabs can't be parked or opened via `windows.create`. |
| `openExtensionPage(path, {width, height})` | Opens `sidebar.html`, `contexts.html` (palette/popup), `options.html`, … in a tab. Returns a Puppeteer `Page`. |
| `openedPage(url, {ready, timeout})` | Waits for an extension page that a command, link or `browser.tabs.create` opened. Returns its `Page`. |
| `paletteLoaded(page)` | Waits until the palette in `page` has loaded, in any language. Use it before you type into it; text such as "Loading…" is translated. With `{popup: true}` it waits for the real toolbar popup, from another extension page. |
| `call(page, method, params)` | Calls the background API the same way the UI does (`{v: 1, method, params}`). Use for **setup** only. |
| `shot(page, name)` | Saves `NN-name.png` in the out dir; returns the path. |
| `text(page, selector)` | `innerText`, for assertions. |
| `focused(page)` | One-line description of `document.activeElement` (`button#save "Save"`, or `body`). |
| `tab(page, {shift, times})` | Presses Tab / Shift+Tab and returns where focus went after each press. |
| `contextMenu(page, selector)` | Opens the page's context menu on an element (right-click). |
| `refocus(page)` | Re-focuses this tab and window after an action focused another window. For the sidebar page, also waits until its list has scrolled to that tab and is at rest. |
| `colorScheme(page, "light")` | Switches one extension page to `"light"` or `"dark"`; throws if it did not switch. Other pages keep their theme. |
| `bridge(...args)` | Runs this checkout's `context-tree` binary against this Firefox over real native messaging; returns `{status, stdout, stderr}`. Plan files can go in `ctx.bridgeDir`. |
| `bridgeWithInput(input, ...args)` | Same, with `input` on stdin (for `apply -`). |
| `answerFirefox(allow)` | Waits for Firefox's own permission question and presses Allow (`true`), Deny (`false`) or Escape (`"escape"`). Returns the question's text. In Chrome, which has no such question, it does nothing. |
| `hostManifest` | Path of the manifest in which Firefox finds the native host. Rewrite or remove it to replace the host; Firefox reads it on every connection. |
| `log(step, data)` | Records a step in `report.json` — use it for focus traces and before/after values. |
| `outDir` | The run's output directory, for extra files (traces, JSON dumps). Don't invent env vars for it. |
| `settle(ms)` | Short wait after an action that animates or re-renders. |
| `consoleErrors` | Every `console.error`, uncaught error, unhandled rejection and script that fails to load, of the extension's own pages (in a tab, the real sidebar panel or the real toolbar popup) and its background script, as `[page] message (file:line)`; plus `console.error` and uncaught errors of web pages opened with `openTab`. |
| `expectErrors(...messages)` | Names errors the scenario causes on purpose, each as in `consoleErrors` without the `(file:line)`. |
| `flushConsoleErrors()` | Waits until `consoleErrors` has every extension error that has already happened; without it they arrive within about 100 ms. |
| `inFirefox(expression)` | Runs JavaScript in Firefox's chrome scope and returns its value (a string, number or boolean). |
| `assert` | `node:assert/strict`. Throw to fail. |

Template: copy `tests/e2e/scenarios/smoke.mjs`. Put throwaway scenarios and `--out` dirs in a
folder of your own in the scratchpad, which other agents may share. `vm.mjs` copies in the `.mjs`, `.js` and `.json` files
of that folder, so a scenario can import those, and nothing else from outside the checkout. It does the same for a scenario in a folder that
git ignores. Commit a scenario under
`tests/e2e/scenarios/` only when it protects a flow worth re-running.

### Rules for a scenario that counts as evidence

1. **Drive the real user path.** Click the button, press the key, type into the field. Use `ctx.call`
   only to arrange state (create contexts, park windows), never to perform the action under test.
2. **Keyboard is a first-class path.** For any interactive change, also do it with only the keyboard
   (`ctx.tab`, `ArrowDown`, `Enter`, `Escape`) and assert where focus lands after **every** press
   (`ctx.focused`). Focus that escapes to `body` makes later key presses misbehave in confusing ways.
3. **Text fields with key handlers get an IME check.** Dispatch `keydown` with `isComposing: true` for
   Enter/arrows/Escape and assert nothing happens (headless Firefox can't drive a real IME).
4. **Assert, then screenshot.** An assertion proves the behavior; the screenshot proves the look.
   Take a screenshot of every state an acceptance criterion mentions (before / during / after).
5. **Check side effects, not just the UI.** After a move or delete, re-read state (reload the page or
   `ctx.call(page, "context.list")`) and assert it changed.
6. **No unexpected console errors.** The run fails on any error in `consoleErrors`, whenever it happened, so a
   scenario needs no check of its own. For an error that belongs to the scenario, call `ctx.expectErrors` with its exact
   page and message and a comment naming the problem; the run then also fails if that error doesn't happen.
   `assert.deepEqual(ctx.consoleErrors, [])` in a scenario only fails earlier, at that step.
7. **Compare against main when it matters.** For a bug fix, run the same scenario against
   `baseline` (must fail) and the change (must pass). Soft-check and `ctx.log` before throwing, so one
   scenario produces comparable traces for both.
8. **Never weaken a scenario to make it pass.** If it fails, that is the finding.
9. **Look at every PNG** with the Read tool before claiming anything about how it looks. Check
   clipping, overflow, alignment, contrast, empty states, and long text. If UI text changed, also run
   `--locale pl` (longer strings) and `colorScheme(page, "light")`.

## Feature map

| Surface | Page | How to get there | Notes |
| --- | --- | --- | --- |
| Sidebar | `sidebar.html` | `openExtensionPage("sidebar.html", {width: 360, height: 700})` | Shows the tab's own window, so the sidebar tab itself appears in the tree. Rename: `#rename` → `#name` → Enter. Selection mode: `#select-mode`. "Move to…" opens `<dialog id="move-dialog">`. |
| Command palette / Contexts popup | `contexts.html` | `openExtensionPage("contexts.html", {width: 900, height: 600})`, then `ctx.paletteLoaded(page)` | `#search`, `#results` (listbox). Prefixes: `@` contexts, `>` commands, `#` tabs. `→` opens actions on the active result; `Esc` steps back. |
| Settings | `options.html` | `openExtensionPage("options.html")` | One page per hash: `#home`, `#appearance` (`#density`, `#show-tab-age`, `#tab-dividers`), `#tabs`, `#search`, `#shortcuts`, `#tools` (connection, clients, approvals). Open the page a control is on; only Home's rows also show on Home. |
| Approval screen | `options.html#approval-screen` | Palette → **Approve action** | A popup window with only the waiting requests. Find its page with `ctx.openedPage(url)`, as in `approve-from-affected-window.mjs`. |
| Your tabs | `tabs.html` | `openExtensionPage("tabs.html")`; a known site's breakdown is `tabs.html#github.com` | Counts in `#tab-counts li`, sites in `#tabs-sites`, duplicates in `#tabs-duplicates`. Settings' Home shows the counts in `#home-tab-counts`. For tabs on real sites without loading them, `browser.tabs.create({url, discarded: true, title})`. It refreshes about 250 ms after any tab change, also after its own tab opens, so wait until it is quiet before proving that one change updates it (see `your-tabs.mjs`). |
| Getting started | `options.html#welcome` | `openExtensionPage("options.html#welcome")`, then **Show the steps** (`#welcome-show`) | Opens by itself only after a real install. The harness loads a temporary add-on, which never opens it; `getting-started.mjs` installs an `.xpi` from inside Firefox. The Chrome harness closes the page unless a scenario has `launchOptions = {keepWelcome: true}`. |
| Other pages | `events.html`, `analytics.html`, `group.html` | same | |

### Recipes

- **A saved (parked) context:** from an extension page, `browser.windows.create({url: ctx.pageUrl("A")})`
  via `page.evaluate`, then `ctx.call(page, "context.park", {windowId, name: "Alpha saved"})`.
  Or create several at once with `context.import`; names are limited to 80 characters.
- **Sidebar tab menu:** `ctx.contextMenu(sidebar, "#tree [role=treeitem]:nth-child(2)")`; menu items have
  `role=menuitem`, so find them by `textContent`.
- **A note was saved:** re-read `ctx.call(page, "tree.get")`. (`tab.note.get` needs the browser tab id,
  not the row's `dataset.tabId`.)
- **A paired client:** `ctx.bridge("pair", "--write", "--no-wait", "--name", "Demo CLI")`, then approve the card in
  `options.html` (`#client-pairings .client-card`, button `.actions button.primary`) and
  answer Firefox's question with `ctx.answerFirefox(true)`. The extension starts the host only once it was told to: click
  `#bridge-enabled`, or send `{bridge: "connect"}`. See
  `tests/e2e/scenarios/bridge-v3.mjs` for pairing, reading, `apply`, approving in Settings, and `wait`.
- **What Firefox itself draws**, such as the toolbar badge, also in its light and dark themes: `drawSnapshot` through
  `ctx.inFirefox`. See `approval-badge.mjs`.
- **Many items / scrolling:** create 10+ contexts, then assert `scrollHeight > clientHeight` before
  testing that the highlighted row stays visible.

## Gotchas

- `page.goto()` to `moz-extension://` never resolves under Firefox BiDi; `openExtensionPage` works
  around it. Don't call `goto` on extension URLs yourself.
- `ctx.browser.pages()` can miss an extension page that the extension opened itself: Firefox sometimes sends no
  `browsingContext.contextCreated` for it. It also keeps extension pages that are already closed. Use `ctx.openedPage(url)`.
- Navigation to extension pages needs `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`; `launch()` sets it.
- The real toolbar popup opens with `--pref extensions.openPopupWithoutUserGesture.enabled=true`: focus the
  window, call `browser.browserAction.openPopup({windowId})` from an extension page, then use
  `browser.extension.getViews({type: "popup"})[0]` in that page. The popup sees the real active tab and the
  sidebar's selection. Drive it by dispatching events from that page (untrusted); `ctx.shot` and
  `page.keyboard` do not target it. It ignores Enter and Ctrl+X until its first results are drawn, so after they are
  in the DOM, wait for the popup's own `requestAnimationFrame`. See `openRealPalette` in `park-leave-prompt.mjs`.
- A page's leave prompt (`beforeunload`) on a web page can be answered: `tab.on("dialog", d => d.dismiss())` is Stay
  on page, `accept()` is Leave page. Firefox asks only after the page had user input, so click and type into it first.
  See `park-without-asking.mjs` and `park-leave-prompt.mjs`, which also drives the real toolbar popup during the prompt.
- The harness cannot send input to the real sidebar panel, press `manifest.json` shortcuts, or use Firefox's own
  menus. Test the same page in a tab, and the rest in `explore-in-desktop`. Say in the report what you did not check.
  A scenario can run the code behind a Firefox command from Firefox's chrome scope instead, e.g. Reopen Closed Tab
  (`History:UndoCloseTab`); see `inFirefox` in `tests/e2e/scenarios/reopen-closed-branch.mjs`.
- Dragging with `page.mouse` silently does nothing: `dragstart` and `dragover` fire, but `drop` and `dragend` never
  do, and no error is reported. Test drag and drop in `explore-in-desktop`.
- To drive an extension page in another window, focus that window first and call `openExtensionPage`: it opens the page
  there. See `empty-contexts.mjs`.
- For 600 ms after the palette's list changes, it ignores a mouse click on a result or preview button that came under a
  still mouse. × on a saved tab that came there waits for a move, however long that takes. Pressing again at the same
  place, or `page.mouse.move` to where it already is, is no move. `node tests/desktop/still-mouse.mjs` checks this in the
  real toolbar popup.
- `page.setViewport` fails once an extension page has loaded ("privileged scope"). Pass the size to
  `openExtensionPage`, and open a new page for each width.
- `browser.extension.getViews({type: "sidebar"})` has only the real sidebar panel, not `sidebar.html` in a tab. So the
  palette in a tab sees a selection only while the panel is open: open it with `browser.sidebarAction.open()` in a click,
  and click its rows through that view. See `palette-commands.mjs`, which also takes a picture of the whole Firefox window.
- Native `confirm()`/`alert()` dialogs block the page. On extension pages `page.on("dialog")` fires, but
  `accept()` and `dismiss()` fail ("privileged scope"), so replace `window.confirm` in the page, record the
  question, and say so in the report. See `tests/e2e/scenarios/park-context.mjs`. The desktop can answer the real one.
- Headless Firefox renders the dark theme by default. `page.emulateMediaFeatures` fails ("CDP support is
  required"); use `ctx.colorScheme(page, "light")`. Don't inject a `color-scheme` style: it does not affect
  `prefers-color-scheme`, which Settings uses. For the `shot` command, pass
  `--pref layout.css.prefers-color-scheme.content-override=1` (0 is dark, 1 is light).
- `keyboard.press("Shift+Tab")` doesn't work under BiDi; use `ctx.tab(page, {shift: true})`.
- There is no `ContextMenu` key, and synthetic Shift+F10 doesn't fire `contextmenu`; use `ctx.contextMenu`.
- After a move or reopen focuses another window, synthetic Enter stops activating buttons and
  `page.bringToFront()` fails; call `ctx.refocus(page)`.
- `windows.create` always focuses the new window, also with `focused: false`, and the new window can take focus once
  more while it starts. Record `windows.onFocusChanged` and wait about 500 ms before asserting which window has focus.
- Tabs closed together often close in the same millisecond, but not on a slow machine. A scenario about their order
  stops Firefox's clock while they close; see `inOneMillisecond` in `reopen-together.mjs`.
- After another tab becomes current, the sidebar's list can scroll to it, and for 0.6 s after that it ignores a mouse press
  on anything that was not under the mouse before. `ctx.refocus(page)` waits for it. After any other switch, wait before
  you click in a list that scrolls.
- Type-to-find in the sidebar tree joins keystrokes typed within ~1 s into one search; wait 1.2 s
  between separate searches.
- `page.waitForFunction` can miss a change in a page whose tab is in the background. Poll with `page.evaluate` and
  `ctx.settle` instead.
- **Shortcuts:** neither the harness nor the desktop shows clashes with websites: their test pages
  have no key handlers. Command+Shift+K shipped as the macOS palette default although GitHub uses it
  for its own command palette (#71), and no run caught it. Check every new or changed shortcut, on
  each OS, against Firefox, the OS, and popular web apps (GitHub, Google Docs/Sheets, Gmail, Slack,
  Notion, Jira/Confluence, Figma, VS Code for the Web, and similar), citing their shortcut docs. On a
  clash, either the site or the extension loses the key.
- Activating another tab in the sidebar page's window (a tree row click, `tab.open` with `active: true`) makes the
  sidebar page a background tab: Firefox throttles its timers, so renders and timed UI (such as the status line
  clearing) can lag by more than 1 s. Open setup tabs with `active: false`, call `ctx.refocus(page)` before timing
  checks, and wait with an `until` loop rather than a fixed `settle`.
- Focus tree rows with arrow keys or clicks, not `page.focus`: it doesn't move the tree's roving
  focus and selection the way a user does.
- `accessibility.tabfocus` does not emulate macOS Full Keyboard Access (Tab still reaches buttons).
  Don't claim macOS-specific keyboard behavior from harness runs.
- Some background errors come back in English even under `--locale pl`.
- `--pref general.platform.override=MacIntel` makes `navigator.platform` report macOS, in extension pages and the
  background, but not `runtime.getPlatformInfo()`. A scenario can replace the native host by rewriting
  `ctx.hostManifest`. See `host-commands.mjs`.
- Firefox's `Intl` is not Node's: a narrow minute is `5min` in Firefox and `5m` in Node. Compare against the page's
  own formatter (for example `window.ageLabel(...)` in `page.evaluate`) instead of literal strings, and fake the
  Firefox output in `vm` tests when the difference matters.
- `consoleErrors` has only what the extension's code logged with `console.error` or threw without catching, and scripts
  that failed to load. Other messages
  Firefox itself writes about the extension are left out, e.g. an unknown `i18n.getMessage` key, an ignored
  `windows.create` option, or a page that closed during a `browser.*` call. So are warnings, and errors the extension
  catches and shows. If something silently does nothing, check the reply of
  `ctx.call` and the page's `#status` / `role=status` text.

## Improving this skill

When you hit a new gotcha or reach a new surface, add it to the feature map or gotchas above in the same
PR. A repeated mistake gets fixed here, not re-learned.
