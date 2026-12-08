---
name: verify-extension
description: Drives the Context Tree extension in a real Firefox (headless, fresh profile) to prove a change works as a user sees it, and captures screenshots and console errors as evidence. Use when verifying a feature or bug fix end to end, reviewing a PR, reproducing a UI bug, or whenever someone asks "does it actually work / how does it look".
---

# Verify the extension in real Firefox

Unit tests run the scripts in a Node `vm` with a simulated `browser`. They cannot show layout, focus,
keyboard flow, dialogs, or real WebExtension API behavior. This skill does. A change is not verified
until a scenario has run against real Firefox and you have **looked at the screenshots**.

## The lever: `tests/e2e/drive.mjs`

```sh
npm --prefix tests/e2e ci                      # once per checkout/worktree
node tests/e2e/drive.mjs doctor                # Firefox found, extension loads, harness OK
node tests/e2e/drive.mjs run path/to/scenario.mjs --out DIR   # run a scenario, write PNGs + report.json
node tests/e2e/drive.mjs shot sidebar.html --out DIR          # quick look at one page
scripts/test.sh e2e                            # committed smoke scenario
```

`--extension DIR` (or `CT_EXTENSION_DIR`) loads another checkout's `extension/` folder, e.g. a PR
worktree, while using this checkout's harness. `report.json` records which folder was loaded — check it.

`--headed` shows the window (only when a human is watching). Default output is
`tests/e2e/artifacts/<scenario>/` (gitignored). `report.json` holds `ok`, `error`, and `consoleErrors`.

Each run launches Firefox with a fresh temporary profile, installs `extension/` as a temporary add-on
over WebDriver BiDi, and pins its UUID, so nothing touches the user's profile.

## Writing a scenario

A scenario is an ES module whose default export receives `ctx` (see `tests/e2e/firefox.mjs`):

| `ctx.` | What it does |
| --- | --- |
| `openTab(url)` | New web tab in the current window. Use `data:text/html,<title>X</title>` for fake pages (no network). |
| `openExtensionPage(path, {width, height})` | Opens `sidebar.html`, `contexts.html` (palette/popup), `options.html`, … in a tab. Returns a Puppeteer `Page`. |
| `call(page, method, params)` | Calls the background API the same way the UI does (`{v: 1, method, params}`). Use for **setup** only. |
| `shot(page, name)` | Saves `NN-name.png` in the out dir; returns the path. |
| `text(page, selector)` | `innerText`, for assertions. |
| `settle(ms)` | Short wait after an action that animates or re-renders. |
| `consoleErrors` | Collected `console.error` and uncaught errors from every page. |
| `assert` | `node:assert/strict`. Throw to fail. |

Template: copy `tests/e2e/scenarios/smoke.mjs`. Put throwaway scenarios in the scratchpad or the out
dir. Commit a scenario under `tests/e2e/scenarios/` only when it protects a flow worth re-running.

### Rules for a scenario that counts as evidence

1. **Drive the real user path.** Click the button, press the key, type into the field. Use `ctx.call`
   only to arrange state (create contexts, park windows), never to perform the action under test.
2. **Keyboard is a first-class path.** For any interactive change, also do it with only the keyboard
   (`page.keyboard.press("Tab")`, `ArrowDown`, `Enter`, `Escape`) and assert where focus lands:
   `page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))`.
3. **Assert, then screenshot.** An assertion proves the behavior; the screenshot proves the look.
   Take a screenshot of every state an acceptance criterion mentions (before / during / after).
4. **Check side effects, not just the UI.** After a move or delete, re-read state (reload the page or
   `ctx.call(page, "context.list")`) and assert it changed.
5. **End with `assert.deepEqual(ctx.consoleErrors, [])`** unless an error is expected and explained.
6. **Never weaken a scenario to make it pass.** If it fails, that is the finding.
7. **Look at every PNG** with the Read tool before claiming anything about how it looks. Check
   clipping, overflow, alignment, contrast, empty states, and long text.

## Feature map

| Surface | Page | How to get there | Notes |
| --- | --- | --- | --- |
| Sidebar | `sidebar.html` | `openExtensionPage("sidebar.html", {width: 360, height: 700})` | Shows the tab's own window, so the sidebar tab itself appears in the tree. Rename: `#rename` → `#name` → Enter. Selection mode: `#select-mode`. "Move to…" opens `<dialog id="move-dialog">`. |
| Command palette / Contexts popup | `contexts.html` | `openExtensionPage("contexts.html", {width: 900, height: 600})`, wait until `#status` is not `Loading…` | `#search`, `#results` (listbox). Prefixes: `@` contexts, `>` commands, `#` tabs. `→` opens actions on the active result; `Esc` steps back. |
| Settings | `options.html` | `openExtensionPage("options.html")` | Approvals, local connection, search preferences. |
| Other pages | `events.html`, `analytics.html`, `group.html` | same | |

## Gotchas

- `page.goto()` to `moz-extension://` never resolves under Firefox BiDi; `openExtensionPage` works
  around it. Don't call `goto` on extension URLs yourself.
- Navigation to extension pages needs `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`; `launch()` sets it.
- Not reachable yet: Firefox chrome UI — the real sidebar panel, the toolbar popup itself, the toolbar
  badge, keyboard shortcuts from `manifest.json` commands, context menus. Test the same page in a tab,
  and check badge/command behavior through the API (`browser.browserAction.getBadgeText` from an
  extension page via `page.evaluate`). Say explicitly in the report what you could not reach.
- In a tab, `browser.extension.getViews({type: "sidebar"})` is empty, so the palette sees no sidebar
  selection. Arrange selection-dependent flows from the sidebar page instead.
- Native `confirm()`/`alert()` dialogs block the page: handle them with `page.on("dialog", d => d.accept())`.
- Headless Firefox renders the dark theme by default. If a change touches colors, also check light:
  `await page.emulateMediaFeatures([{name: "prefers-color-scheme", value: "light"}])`.
- Background-script errors are not captured in `consoleErrors`. If something silently does nothing,
  check the reply of `ctx.call` and the page's `#status` / `role=status` text.

## Improving this skill

When you hit a new gotcha or reach a new surface, add it to the feature map or gotchas above in the same
PR. A repeated mistake gets fixed here, not re-learned.
