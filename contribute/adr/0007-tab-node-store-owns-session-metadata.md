# 0007. One tab node store owns per-tab session metadata and caches it

## Status

Proposed – awaiting user review

## Context

Each open tab carries one session value under the key `"node"`. It holds the metadata of its **Tab node**: stable ID, parent, folding, label, **Tab note**, opening time, and last-use time. Firefox keeps the value with the tab across restarts and session restore.

Before this change, twelve call sites wrote that value with `browser.sessions.setTabValue(tabId, TAB_KEY, tabMetadata(...))`. They were spread across `background.js` (`windowTree`, `createContextTab`, `modifyTab`, `placeTab` twice, `closeTabs`, `tabNote`, `tab.open`, `recordTabUse`), `move.js` (`applyTreeLinks`), and `undo.js` (`undoClosedBranch` and its rollback). Three more sites read it with `getTabValue`. The key and the record shape leaked to all of them. The architecture review listed this as candidate 5, "A Tab node store that owns session metadata".

The UI performance work (`docs/decisions/ui-accessibility-performance.md`, decision 4) found the runtime cost of that design. Every sidebar refresh calls `tree.get`, which runs `windowTree`, which made one `getTabValue` IPC call per tab. That is 500 calls per refresh in a 500-tab window, even though the values change only when this extension writes them.

## Decision

Add `extension/tab-node-store.js`, a classic background script listed in `manifest.json` after `tab-tree.js` and before its callers (ADR 0003). It owns the `"node"` key and its record shape. Its interface:

- `tabMetadata(fields)` returns the stored record shape, with defaults for missing fields. It moved here from `background.js`.
- `readTabNode(tab)` and `readTabNodes(tabs)` take native tabs (`{id, windowId}`) and return the stored value, or `undefined`. A cache hit returns a copy and makes no Firefox call.
- `writeTabNode(tabId, fields)` stores `tabMetadata(fields)`. The cache is updated only after Firefox accepts the write. A failed write drops the cache entry and rethrows.
- `assignedTabId(tabId, taken)` returns the stable ID generated for a tab that has no usable stored one (no value, or an ID another tab in the window already uses, as after duplicating a tab). It returns the same ID on every read, so reads that don't write (`persist = false`, used by the action and read-only paths) agree with each other and action snapshots stay comparable. These IDs live only in memory: the store forgets one when `writeTabNode` stores it or when the tab is forgotten.
- `forgetTabNode(tabId)` and `forgetWindowTabNodes(windowId)` invalidate entries.
- `loadTabNodes()` fills the cache from every non-private tab.

The cache is a `Map` keyed by native tab ID. Rules:

- A read caches only a stored value. A missing value is asked again next time.
- Each entry has a version. Writes and invalidations change the version, and a read fills the cache only if the version has not changed while Firefox was answering. A slow read therefore cannot overwrite a newer write.
- `background.js` registers the invalidation listeners: `tabs.onRemoved` (forget the tab) and `windows.onRemoved` (forget the tabs last read in that window). A tab that moves to another window keeps its entry: `background.js` calls `startTabNodeMove` on `tabs.onDetached` and `finishTabNodeMove` on `tabs.onAttached`, which notes the new window and stores the cached value again once the move is over. (Until #241, attaching and detaching forgot the tab, and the next read could find no value and store a new ID over the tab's name, note and parent. Firefox carries a loaded tab's value to a new window only when that window has painted, after reporting the tab as attached, and the old value then replaces what was written meanwhile. An unloaded tab's value it does not carry over at all. The move is over when Firefox no longer lists the tab in the window it left.) At background start, it queues `loadTabNodes` on the background's serial queue.

All twelve write sites and all three read sites now call the store. No other script calls the `sessions` tab value API, and a test checks this. Repair of damaged trees (duplicate IDs, missing parents, cycles, opener links) stays in `windowTree`. It runs on every read, so behaviour does not change. (Since #80, a parent missing from the window is not written back: the stored parent can be a closed tab that comes back with the same ID, and the child rejoins it then. Since #103, the child shows under the closed parent's nearest open ancestor, from the closed tabs' parents that `background.js` remembers in `closedTabParents.v1`.)

Measured with the fake Firefox in `tests/helpers/firefox.js`, which now counts `getTabValue` calls. `tree.get` with `appearance: true`, after one warm-up refresh:

| Tabs | `getTabValue` calls per refresh, before | After |
| --- | --- | --- |
| 10 | 10 | 0 |
| 100 | 100 | 0 |
| 500 | 500 | 0 |

The cost moves to one read per tab at background start, plus one read per new tab the first time it is seen.

## Alternatives considered

- **Keep reading Firefox on every refresh.** Rejected. Firefox has no batch `getTabValue`, so the cost stays O(tabs) IPC calls per refresh.
- **Memoize reads only within one request.** Rejected. Most requests already read each tab once, so this saves nothing across refreshes, which is where the cost is.
- **The full store from the architecture review: `readTree` and `writeNodes` with repair and diffed writes inside the module.** Deferred. Moving repair out of `windowTree` would also move opener-link and opening-time rules, which depend on `openingTimes` in `background.js`. This change takes the part that removes the leak and the IPC cost. The fuller store can grow from this interface later.
- **Invalidate on every `tabs.*` event, such as `onUpdated` and `onMoved`.** Rejected. Those events change native tab state, not the session value. Only this extension writes the session value, so the writes keep the cache current.
- **Optimistic cache update before the write.** Rejected. If the write failed, the cache would claim a value that Firefox does not have. Tests simulate this for the move and branch-undo rollbacks.
- **An ES module or a class.** Rejected for consistency with ADR 0003. The callers hold plain records, so a class would add wrapping without hiding anything (as in ADR 0001).

## Consequences

- Callers never see `TAB_KEY`. A schema change to the record is made in one file.
- A warm sidebar refresh makes no `getTabValue` calls. `tests/test_tab_node_store.js` has a regression test for this.
- Risk: **session restore.** When Firefox starts, the background can start before Firefox finishes restoring tab values. Missing values are not cached, so they are read again later. However, a refresh during that window still repairs a missing value by writing a new ID, as it did before, and the write is cached. Before this change, a value that Firefox restored afterwards would win at the next read. Now the cache keeps the repaired value until the tab is removed. The same applies to any value that Firefox replaces after the cache has read it. Restoring a closed tab or window creates new tab IDs, so it does not hit old entries. This has not been checked in a live Firefox.
- Risk: **other writers.** Session values are scoped per extension, so other extensions cannot write this key. The remaining risk is code in this extension that calls `browser.sessions.*TabValue` directly. A test fails if any extension script other than the store does that. The cache would also miss writes made from the background's devtools console.
- Risk: **a tab that moves before its value was ever cached.** An unloaded one loses the value. So the background reads every open tab when it starts and every tab when it opens, also the unloaded ones that Firefox reopens with a window.
- Risk: **missed events.** Native tab IDs are not reused within a browser session. A stale entry for a removed tab therefore wastes a little memory but is never read.
- The background is a persistent MV2 page, so the cache and the IDs from `assignedTabId` live for the whole browser session. If the background ever becomes an event page, `loadTabNodes` refills the cache of stored values at each start, but the IDs from `assignedTabId` cannot be refilled: they were never stored. A tab without a stored ID would then get a new ID after each restart of the background, and approvals would again fail with `Tabs changed` when nothing changed (#79). That design would need to store those IDs, or keep them in `storage.session`.
- Memory: one small record per open tab.
