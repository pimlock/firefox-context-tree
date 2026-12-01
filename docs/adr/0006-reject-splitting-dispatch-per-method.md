# 0006. Rejected: splitting `dispatch` into per-method handler modules

## Status

Proposed – awaiting user review

## Context

`dispatch` in `background.js` is a switch with about 30 internal API methods. Some cases are inline (`context.bind`, `context.park`, `context.switch`, `tab.open`). A common suggestion is a handler registry with one file per method.

## Decision

Keep the switch as the single table of the internal API. Extract a case into a named function only when it gains behaviour of its own, as `closeTabs`, `moveTabs`, and `tabNote` already have.

## Alternatives considered

- **One module per method plus a registry.** Rejected. Most cases validate arguments and call one function, so each file would be a shallow module and fail the deletion test. One switch shows every method, its argument coercion, and the analytics name in one place, which gives locality. A registry would spread them across files.

## Consequences

The real seam problem near `dispatch` is different. Listener registration and module code share one file, so tests cut `background.js` by string offsets. That problem is tracked separately as a candidate in the architecture review.
