# 0001. Tab tree rules live in one pure module

## Status

Proposed – awaiting user review

## Context

A **Tab tree** loses nodes in several flows: closing tabs, moving tabs to another **Context**, saving a window that contains **Unsupported pages**, recording a **Branch undo**, and building the read-only export for a **Review grant**. In every case the product rule is the same: children of a removed node attach to their **Nearest surviving ancestor** (README: "Closing a parent preserves unselected children and attaches them to the nearest surviving ancestor").

Before this change the rule was implemented five times, each with its own parent-walk loop (`partitionTree` in `move.js`, `closeTabs` in `background.js`, `saveBranchUndo` in `undo.js`, `reviewTabs` in `review-access.js`), and branch expansion ("this tab plus its descendants") twice. The pure function `partitionTree` was only tested through the action harness, so a fix in one copy did not reach the others.

## Decision

Create `extension/tab-tree.js`, a pure module with no Firefox access, loaded as a classic background script before its callers. Its interface:

- `descendantIds(tree, rootIds)` → `Set` of IDs below the roots.
- `pruneTree(tree, survives)` → the surviving nodes, in order, as copies whose `parentId` is the nearest surviving ancestor or `null`.
- `partitionTree(tree, tabIds, includeDescendants)` → `{transferred, remaining}`, two valid trees.
- `validateParent(byId, tabId, parentId)` → throws on a missing parent or a cycle.

All five call sites use it. `tests/test_tab_tree.js` tests the rules directly; the action harness tests them through close, branch undo, and read-only export.

## Alternatives considered

- **Leave the loops in place and add unit tests for `partitionTree` only.** Rejected: the bugs would sit in the other four copies, which the tests would not reach.
- **A `TabTree` class wrapping the array.** Rejected: every caller already holds plain arrays that it reads from `browser.sessions` or storage and writes back, so wrapping and unwrapping would add interface without hiding behaviour.
- **Put the helpers in `background.js`.** Rejected: `background.js` registers listeners at load time, so tests have to slice it by string offsets. A separate file can be loaded whole.

## Consequences

- `pruneTree` normalises a parent that cannot be resolved to `null`. Before, a dangling chain could leave `undefined`. All readers already treat both values as "root".
- `sidebar.js` still has its own `includeBranch` and drag-cycle checks. It runs in the sidebar page, which does not load background scripts. Sharing the module there would require a script tag, and that is left to the UI work. The UI work then added `TreeNav.canPlace` in `tree-nav.js`, which is a second copy of the cycle rule. Integration did not reconcile it. Loading `tab-tree.js` in `sidebar.html` and reusing `validateParent` is an open follow-up.
- `restoredTree` in `undo.js` walks the parents of the recorded order, not of the merged tree, so it keeps its own loop.
