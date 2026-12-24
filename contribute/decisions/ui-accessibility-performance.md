# UI accessibility, keyboard UX, and rendering performance

Scope: sidebar (`sidebar.*`), Contexts / command palette popup (`contexts.*`), and the shared styles of the options, events, and analytics pages. References: WAI-ARIA Authoring Practices (APG) Tree View and Combobox patterns, Sidebery v5 and Tree Style Tab (TST) sidebar behaviour, Firefox's own tab strip and address bar.

Each entry is **Status: Proposed – awaiting user review**. The code for every "Implemented" decision is on this branch and can be reverted per commit.

Measurements below come from `tests/test_sidebar_tree.js` and a one-off script that ran the previous and the new `renderTree` against the same fake DOM, in Node 22 on an Apple Silicon laptop. They count DOM work and JavaScript time only. No layout. I could not start a real Firefox in this environment (headless Firefox hung), so nothing here has been checked in a live browser yet. See "Manual checks" at the end.

---

## 1. The tab list is an ARIA tree with a roving tabindex

**Decision (implemented).** `#tree` is `role="tree"`. Each `<li>` is `role="treeitem"` and is the focus target. Nested lists are `role="group"`. Each item carries `aria-level`, `aria-expanded` (branches only), `aria-selected` (selection mode only, with `aria-multiselectable` on the tree), `aria-current="true"` for the active tab, `aria-label` (title, "Pinned:", "(unloaded)", and "N hidden tabs" when folded), and `aria-description` (opening time, "Has a note"). Exactly one item has `tabindex="0"`. It defaults to the active tab and then follows keyboard and mouse focus. The twisty, note, and close buttons stay for pointer use, with `tabindex="-1"` and `aria-hidden="true"`. Pressing them doesn't move focus. The `.tab` element is now a `<div>` instead of a nested `<button>`.

**Rationale.** Before, every row had 2–4 buttons in the Tab order. A 500-tab window had up to 2,000 tab stops, and screen readers heard a flat list of buttons with no hierarchy. The APG tree pattern gives a single tab stop, announces level, expansion, and position for free, and matches what Firefox's tab strip and TST expose. Buttons nested inside a treeitem are not valid ARIA children and get announced twice, so the redundant ones are hidden. Every hidden button has a keyboard equivalent (see 2).

**Alternatives.** (a) `aria-activedescendant` on the tree container instead of moving focus. Rejected because `focus()` on real elements is simpler with nested groups and scrolls naturally, and Firefox's own tree widgets move focus. (b) Make the `.tab` button the treeitem. Rejected because ARIA requires the group to be a descendant of its treeitem. (c) Explicit `aria-setsize`/`aria-posinset`. Skipped: browsers compute them from the DOM, and setting them would mutate every sibling when one tab opens.

**Status: Proposed – awaiting user review**

## 2. Keyboard model for the tree (`extension/tree-nav.js`)

**Decision (implemented).** A pure, DOM-free module maps keys to commands and is unit tested (`tests/test_tree_nav.js`):

| Key | Command |
| --- | --- |
| Up / Down / Home / End / PageUp / PageDown | Move focus. No wrap-around, per APG |
| Right | Expand a folded branch, or move to its first child |
| Left | Fold an expanded branch, or move to the parent |
| Enter / Space | Show the tab. In selection mode, toggle selection |
| Shift + movement keys, Shift+Space | Extend a range. Enters selection mode with the focused row as anchor |
| Delete | Close the tab, or the folded branch (same as the × button) |
| Alt+Shift+Up/Down | Place before the previous sibling, or after the next sibling |
| Alt+Shift+Right/Left | Become the last child of the previous sibling, or move after the parent |
| ContextMenu / Shift+F10 | Open the tab menu (native `contextmenu` event, positioned under the row) |
| Escape | Leave selection mode |
| Printable characters | Type-ahead to the next title with that prefix, with or without Polish letters (700 ms buffer). A repeated letter cycles |
| Down in the search field | Move into the tree |

Ctrl and Cmd combinations pass through to Firefox, except those that #92 added for actions of the tab menu, search, and undoing a close. Left and Right swap in RTL layouts. While a search filter is active, branches are forced open as before, so Left and Right only move focus.

**Rationale.** These are the APG tree defaults plus the two things a tab tree needs. *Delete* closes, because the × button is otherwise unreachable without the menu. *Alt+Shift+arrows* give a keyboard alternative to drag-and-drop (WCAG 2.5.7). Sidebery and TST both offer move-up/down and indent/outdent commands. The moves call the existing `tab.place` API with the same `before`/`after`/`inside` positions a drop uses, and the same pinned-boundary rule (`TreeNav.canPlace`, shared with drag). No background changes were needed.

**Alternatives.** (a) Ctrl+arrows for moving. Rejected because Ctrl+arrows mean "move focus without selecting" in APG multi-select trees. Alt+Left is Firefox Back. (b) No Delete binding, to avoid accidental closes. Rejected because Firefox's Ctrl/Cmd+Shift+T and **Undo close branch** cover mistakes, and the binding needs focus in the tree. (c) Page size fixed at 10. Instead it is derived from the viewport and row height.

**Status: Proposed – awaiting user review**

## 3. Keyed, incremental tree rendering

**Decision (implemented).** `renderTree` keeps a `rowCache` keyed by tab ID. Each `<li>` is created once per tab and keeps its identity. Its row content is rebuilt only when a per-row key changes. The key covers title, URL, favicon, pinned, discarded, note, folded, branch/expanded/hidden-count, selection, and note visibility. Children are reconciled with `syncChildren`, which moves only out-of-place nodes. Attributes are written through `setAttr`, which skips unchanged values. Row event handlers moved to delegated handlers on `#tree`, which look tabs up by ID in `tabsById`. Cached rows therefore never hold stale tab objects, and drag targets always see the current tree. Hidden-descendant counts are memoised, which removes an O(n²) worst case for deeply nested folded branches.

**Measured.** One title change, previous code vs. new code (fake DOM):

| Tabs | Elements created | Nodes inserted | JS time |
| --- | --- | --- | --- |
| 500, previous | 2,700 | 3,200 | 8.4 ms |
| 500, new | 5 | 7 | 3.0 ms |
| 2,000, previous | 10,800 | 12,800 | 33.0 ms |
| 2,000, new | 5 | 7 | 8.6 ms |

In Firefox the gap is wider than these numbers show. The old path also discarded and re-laid-out the whole list (`replaceChildren` on the root) and lost scroll anchoring and focus. The new path changes one row's subtree. Focus survives updates because the focused `<li>` persists. When a focused row disappears (closed, or hidden by a fold), focus moves to its neighbour or nearest visible ancestor. A test asserts that a 500-tab update creates at most 6 elements and keeps focus.

**Alternatives.** (a) Virtual scrolling, as Sidebery does for very large panels. Rejected for now: it breaks native find-in-page and the tree's nested-group semantics, and it adds the most code. With keyed updates, the remaining per-update cost is O(n) cheap JavaScript (~9 ms at 2,000 tabs). Revisit if windows with 5,000+ tabs are common. (b) A diffing library or framework. Not allowed (no build step), and not needed.

**Status: Proposed – awaiting user review**

## 4. Fewer and better-batched refreshes

**Decision (implemented).**
- `tabs.onUpdated` is registered with a filter, `{windowId, properties: [title, url, favIconUrl, pinned, discarded, hidden, mutedInfo]}`. (`openerTabId` was removed during integration: it is not a valid `tabs.UpdatePropertyName`, and Firefox threw on it, which left the sidebar blank. Opener links arrive with `onCreated`.) (`mutedInfo` was added with **Mute tab** in the tab menu.) Loading-status, audible, attention, and sharing changes, and events from other windows, no longer trigger a refresh.
- `tabs.onCreated`, `onActivated`, and `onMoved` ignore other windows. `onRemoved`, `onAttached`, `onDetached`, `windows.onRemoved`, and `storage.onChanged` keep refreshing unconditionally, because they can change context names or move targets.
- The 80 ms trailing debounce now has a 300 ms maximum wait. During a continuous burst, such as reopening a 500-tab context, the sidebar updates at least ~3 times per second instead of staying stale until the burst ends.

**Rationale.** Each refresh calls `tree.get`, which does one `sessions.getTabValue` per tab in the background, plus `context.list`. Before, a page load in *any* window fired 3–6 `onUpdated` events (status, title, favicon), and every open sidebar re-queried its whole window. The filter removes most of those wake-ups at the source. `requestAnimationFrame` batching was considered, but the refresh is already async (it awaits the background) and coalesced by the debounce, so rAF would add latency without saving work.

**Follow-up for the architecture work (done in ADR 0007, `tab-node-store.js`).** The background `tree.get` costs O(tabs) `getTabValue` IPC calls on every refresh. Caching tab metadata in the background and invalidating it on `tabs.*` events and `setTabValue` would make each refresh nearly free. That belongs to `background.js`, which another agent is refactoring.

**Status: Proposed – awaiting user review**

## 5. Context menu positioning and keyboard

**Decision (implemented).** `TreeNav.menuPosition` (tested) places the menu at the pointer. When the menu would overflow the bottom, it flips above the pointer, or above the row for keyboard-opened menus. It clamps to the viewport and sets a `max-height` with `overflow-y: auto` when the menu is taller than the sidebar. Measurement uses `scrollHeight` and `documentElement.clientWidth`, so a vertical scrollbar no longer pushes the menu under it. Focus goes to the first *enabled* item (defensive: today the first item is always enabled). Home and End work in the menu. Scrolling inside the menu no longer closes it. Items are grouped into sections in the order of Firefox's tab menu (`SIDEBAR_MENU_SECTIONS` in `tab-actions.js`), with an `<hr>` (role `separator`) only between sections that have items. Keys move between enabled buttons, so they skip separators. The menu has no submenus or access keys. Notes get a **Show note** / **Hide note** item, the keyboard path to the hidden note toggle.

**Alternatives.** Firefox's `menus.overrideContext` / native menus for the sidebar. Rejected because it needs the `menus` permission (a new install-time permission) and would change every menu label and action path.

**Status: Proposed – awaiting user review**

## 6. Drag-and-drop robustness

**Decision (implemented).** Drag handlers are delegated on `#tree` and read the live `tabsById`, `firstUnpinnedId`, and `lastPinnedId`. Before, each row captured the tab map from the render that created it. That was safe only because every change rebuilt every row. With cached rows (decision 3), per-row closures would validate drops against stale ancestry, so delegation is required. Drop zones (`TreeNav.dropZone`) and the cycle/pinned rules (`TreeNav.canPlace`) are shared with keyboard moves and unit tested. Dragover outside any row clears the indicator. Drops from other sources (links, other windows' sidebars) are ignored because they have no `draggedTabId`. Renders are still deferred during a drag, so the drag source is never detached, which would suppress `dragend`.

**Skipped.** Dragging tabs *out* of the sidebar (setting `text/uri-list`) would let a drop on the tab strip or another app open a copy. That is new behaviour with surprising effects, so it is left for the user to decide.

**Status: Proposed – awaiting user review**

## 7. Palette (Contexts / command palette) combobox

**Decision (implemented).** The existing combobox/listbox with `aria-activedescendant` was already correct and is kept. Changes:
- Results render in batches of 100. More are appended when the highlight comes within 5 of the end or the list is scrolled near the bottom. Every option has `aria-setsize`/`aria-posinset` for the full match count. Search with bookmarks enabled can have thousands of matches, and the old code rebuilt every one of them on every keystroke.
- The lowercase search text is cached per entry (`entry.haystack`).
- The × buttons inside options leave the Tab order (`tabindex="-1"`). An option is presentational to assistive technology, and Tab used to walk through every result's ×. **Shift+Delete** closes the highlighted result instead. This follows Firefox's address bar, which removes the highlighted suggestion with Shift+Delete. When the search field has selected text, Shift+Delete stays with the field (Cut on Windows); this guard was added during integration. The option has `aria-keyshortcuts`, and the footer shows a "⇧ Del Close" hint when any result can be closed.
- PageUp/PageDown move by five options. Home and End stay with the text field, per APG combobox guidance.

**Alternatives.** (a) Hard cap at N results with "type to narrow". Rejected because it hides matches. (b) Shift+Backspace as on macOS Firefox. Rejected because users often still hold Shift while correcting a capital letter, and closing a live tab has no confirmation.

**Update (#92, #299).** Ctrl+X, or Command+X on macOS, closes and parks; it cuts when text is selected. Shift+Delete still works, and Shift+Backspace only with an empty search field. No key deletes a saved context or removes a tab from one.

**Status: Proposed – awaiting user review**

## 8. Focus visibility, forced colors, high contrast, motion, and theme

**Decision (implemented).**
- The focus ring for tree items is drawn on the row (`[role=treeitem]:focus-visible > .row`), not the whole `<li>`. Otherwise it would surround the entire subtree.
- `@media (forced-colors: active)` blocks in `sidebar.css`, `contexts.css`, and `analytics.css`. Windows High Contrast drops backgrounds and box-shadows, so the active tab (inset shadow), selected rows, drop indicators, the highlighted palette option, pressed search toggles, menu focus, and analytics bars were invisible. They now use borders, outlines, or `forced-color-adjust: none` with `Highlight`/`HighlightText`.
- `@media (prefers-contrast: more)` strengthens the line, guide, and muted colours in the sidebar and palette.
- **Reduced motion: no change needed.** None of these pages animate or use smooth scrolling (checked: no `transition`, `animation`, or `behavior: smooth`). Recorded so the next animation adds a `prefers-reduced-motion` guard.
- **Theme: kept the system-colour approach.** The sidebar and popup use `color-scheme: light dark` with `Canvas`/`CanvasText`/`Highlight`. In extension pages, Firefox resolves these from the browser theme's light/dark preference, so they already follow Firefox. Matching a custom theme's exact colours needs `theme.getCurrent()`, which requires the `theme` permission, plus listening to `theme.onUpdated`. Rejected as not cheap: a new permission prompts every existing user on update.

**Status: Proposed – awaiting user review**

## 9. Not changed

- **Options, events, and analytics pages.** They already use landmarks, labelled sections, `role="status"`, `:focus-visible`, and dark-mode rules. The only gap found was the analytics bars in forced colors (fixed in 8).
- **Live announcement of the palette result count.** APG doesn't require it, and the existing status line already announces "No matches.". Left as is to avoid chatter on every keystroke.

## Manual checks still needed in Firefox

1. NVDA or VoiceOver on the sidebar: confirm items read as "Tab title, level 2, expanded, 3 of 5", and that `aria-description` is read.
2. Shift+F10 and the Menu key open the tab menu under the focused row.
3. Windows High Contrast (or `about:preferences` → Colors → Override "Always"): active, selected, drag indicators, and the palette highlight are visible.
4. Drag-and-drop in a 500+ tab window, and reopening a large context with the sidebar open, should stay responsive.
