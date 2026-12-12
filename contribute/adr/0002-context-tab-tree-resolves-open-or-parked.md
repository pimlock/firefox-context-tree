# 0002. One interface resolves whether a context's tab tree is open or parked

## Status

Proposed – awaiting user review

## Context

A **Context**'s **Tab tree** lives in one of two places. For an **Open context**, it is in the bound window's session values. For a **Parked context**, it is in the stored context record. Every reader that accepts a context ID has to make this choice. `closeTabs`, `tabNote`, and `actionContext` each looked up the context, scanned the open windows for its binding, and then picked `windowTree(...)` or `context.tabs`. They represented "parked" differently: `undefined` in two places, `null` in another, and `context && liveId === undefined` in a third. Whether the read repaired and persisted tab metadata (`persist`) was also chosen separately at each site.

## Decision

Add `contextTabTree({contextId, windowId}, persist = true)` to `background.js`, next to `contextById`. It returns `{items, context, windowId, tabs}`:

- If `contextId` is given, the open window bound to that context wins. A stale `windowId` is ignored. If the context is parked, `windowId` is `null` and `tabs` is the saved tree.
- If no `contextId` is given, it reads the given window, named or unnamed, and `context` is `null`.
- `windowId === null` is the only marker for a parked context.
- `persist = false` reads a window without writing repaired metadata. The read-only and action paths use this mode. A tab without a stored stable ID, such as a duplicated or unloaded tab, gets the same generated ID on every read until a persisting read stores it, so action snapshots stay comparable.

`closeTabs`, `tabNote`, and `actionContext` use it. The action module's `actionContext` uses it too, and that module's snapshot, approval, and execution checks depend on `actionContext`, so they inherit the same rule.

## Alternatives considered

- **Also own the write side (`writeContextTabTree`).** Deferred: the writers differ in ways the product relies on. For example, closing tabs in a parked context updates `savedAt`, while editing a note does not, and live writes go through each tab's session value. One write interface would need flags for these differences, so the interface would grow about as large as the implementation. ADR 0007 has since routed every live per-tab session write through `writeTabNode`, so callers no longer write the session value directly. A single `writeContextTabTree` that also covers parked contexts is still deferred.
- **Move it to a new file.** Rejected for now: it depends on `contexts`, `openWindows`, and `windowTree`, which all live in `background.js`. Moving that read path out is a larger change, recorded as the "tab node store" candidate in the architecture review. ADR 0007 implements the session metadata part of that candidate in `tab-node-store.js`. `windowTree` and its repair rules stay in `background.js`.
- **Convert `revealTab`, `moveTabs`, and `undoClosedBranch`.** Not done. Each one already holds the window list for a later `openContext` call, or behaves slightly differently for unnamed windows. Converting them would change the order of Firefox calls without a gain in **Locality**.

## Consequences

- New readers that accept a context ID should call `contextTabTree` and branch on `windowId === null`.
- Tests can call it directly through the action harness's in-memory Firefox adapter.
