# 0009. Pinned tabs stay out of unpinned branches

## Status

Accepted (issue #347)

## Context

Firefox keeps pinned tabs first in the tab strip. A pinned tab under an unpinned one in the tree could not be next to its parent there, so the strip and the tree showed different orders.

## Decision

- A pinned tab is at the top level or under another pinned tab. An unpinned tab can be under a pinned one.
- `readWindowTree` applies the rule when it reads a window, however the tab got its pin or its parent: a pinned tab shows under its nearest pinned ancestor. The stored parent stays, as for tabs that a group's edge separates (ADR 0008), so an unpinned tab goes back to its branch.
- The children of a tab that is pinned stay under it. They are together, and nothing has to be written.
- The strip has the tree's order with the pinned tabs first. `gatherOrder` in `tab-tree.js` says where a branch goes, for open windows and for the simulation of a tool's batch.
- A command that asks for such a parent fails with `pinnedParent`. Neither the sidebar nor the keyboard offers it.
- Saved contexts from before the rule are changed when they are read (`settlePinned`), so every reader sees the tree that opening them gives. Names, notes and folding stay.

## Alternatives considered

- **Allow it, and accept that the two differ.** Rejected by the maintainer.
- **Give the children of a pinned tab to its old parent.** Rejected: it takes a branch apart, and unpinning could not put it together again.
- **Forget the old parent when a tab is pinned.** Rejected: pinning a tab for a while would lose its place for good.

## Consequences

- Parking a context saves the tree as shown, so a tab pinned before that does not go back to its old branch when it is unpinned later.
- When the user moves tabs in Firefox's tab strip, the strip can still differ from the tree, as before.
