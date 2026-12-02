# 0003. Background modules stay classic scripts listed in manifest order

## Status

Proposed – awaiting user review

## Context

The extension has no build step. `manifest.json` loads the background as an ordered list of classic scripts that share one global scope. The HTML pages use `<script defer>` tags. The Node tests load extension files into `vm` contexts and call their globals. New deep modules such as `tab-tree.js` (ADR 0001) need a loading mechanism. Before this change, the action test harness listed background files by hand. It loaded a subset that no longer matched `manifest.json`: `import.js` and `undo.js` were missing.

## Decision

- New background modules are classic scripts that define plain functions. Each module is added to `background.scripts` in `manifest.json`, before the scripts that call it at load time.
- The action test harness reads `background.scripts` from `manifest.json` and loads the scripts in that order. Since the testing merge, the shared helper `tests/helpers/firefox.js` (`loadBackground`) loads every script in full, including `background.js` with its listener registrations. A few older tests in `test_actions.js` still re-run a slice of `background.js` on top of that; they should move to the listeners captured by the helper.
- Pure modules such as `tab-tree.js` must not depend on globals from other scripts, so tests can load them alone.

## Alternatives considered

- **Switch the background to an ES module page (`background.page` with `<script type="module">`).** Rejected for now. Every background file and every `vm`-based test would need to change at the same time. Other work is in progress in those same files, and the change would add no behaviour.
- **Add a bundler.** Rejected: the project deliberately ships unbuilt source that is signed as-is.

## Consequences

- Load order is now tested: a script missing from the manifest fails tests the same way it would fail in Firefox.
- Global names are a shared namespace. New module functions need names that are specific to their domain.
- Cutting `background.js` by string offsets remains a weak test seam. It is listed as a candidate in the architecture review.
