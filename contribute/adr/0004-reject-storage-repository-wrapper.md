# 0004. Rejected: a generic storage repository module

## Status

Proposed – awaiting user review

## Context

Thirteen background call sites read `browser.storage.local.get(KEY)` and then index `[KEY]` with a fallback, across `contexts.v1`, `reviewAccess.v1`, `actionAccess.v1`, `actionReceipts.v1`, `actionWindow.v1`, `actionPolicy.v1`, `branchUndo.v1`, usage, analytics, and preferences. One obvious refactor is a repository module with `get(key, fallback)` and `set(key, value)` that owns every key.

## Decision

Do not introduce it.

## Alternatives considered

- **A generic `store.get/set` module.** It fails the deletion test. Each call is one line, so deleting the wrapper would only move that line back to its callers. The wrapper would hide no invariant. It would also put every key behind one seam and lose the locality each feature has with its own keys (for example, review keys are in `review-access.js`).
- **Per-concept accessors (such as `actionPolicy()` and `actionWindow()`).** These already exist where a concept has rules, and they are the right shape.

## Consequences

Future reviews should not suggest a storage wrapper unless it would own a real invariant, such as atomic multi-key updates, schema migration, or quota handling.
