# Decisions awaiting review

Agents made these changes while you were away. Every record has the status **Proposed – awaiting user review**. Accept, amend or revert each one.

Branch: `integration/agent-improvements`. It is based on `21f55f7` (main) and not pushed. Run every check with `scripts/test.sh`.

## How the work was organised

| Stream | Source branch | Records |
| --- | --- | --- |
| Architecture (mattpocock `improve-codebase-architecture`, run without user input) | `t3/6f028e4e` | [GLOSSARY.md](../../GLOSSARY.md), [architecture review report](../architecture/architecture-review.html), [ADRs 0001–0006](../adr/) |
| Security review and hardening | `t3/06c749c5` | [security/review.md](../security/review.md) |
| Python bridge, importer, Alfred | `t3/46840349` | [python-tooling.md](python-tooling.md) (bridge and Alfred parts superseded by the Rust host, see [native-bridge.html](../architecture/native-bridge.html)) |
| Testing and CI | `t3/9d53326e` | [testing-and-ci.md](testing-and-ci.md) |
| Sidebar UX, accessibility, performance | `t3/f0bd5274` | [ui-accessibility-performance.md](ui-accessibility-performance.md) |
| Internationalization (issue #4) | `feat/i18n` | [i18n.md](i18n.md) |

The agents worked in separate worktrees, and the orchestrator merged their branches in the order of the table.

## Integration decisions (orchestrator)

1. **Parallel worktrees, then sequential merges.** Each agent worked in isolation and was told to keep its diffs minimal. Conflicts were resolved by hand:
   - `review-access.js` combines the architecture `pruneTree` with the security `reviewTitle` sanitisation. Both have tests.
   - In `bridge.py`, `json_bytes` keeps the Python type hints and the security `allow_nan=False`.
   - `tests/test_actions.js` uses the shared `tests/helpers/firefox.js` harness from the testing stream. It supersedes the manifest-order loader in the architecture stream (ADR 0003 intent kept) and keeps every stream's tests.
   - The README "Development and tests" section combines the testing and Python sections.
2. **Deferred `bridge.py` reformat done.** After the security merge, the ruff exclusions for `bridge.py` were removed and the file was formatted (python-tooling decision 3).
3. **Python lint and types run in `scripts/test.sh` and CI.** A new `pylint` check runs `ruff check`, `ruff format --check` and `mypy`. The Python test command now uses the `pyproject.toml` dev group instead of `--with lz4`.
4. **Two web-ext versions left as they are.** `scripts/sign.sh` is pinned to web-ext 8.10.0 (security) and lint uses 10.8.0 (testing). They were not unified, because a signing change across major versions can't be verified without AMO credentials. **Your call.** Update: the CI release workflow (#2) reuses `scripts/sign.sh`, so signing stays on 8.10.0. Move `sign.sh` to the lint pin once a CI signing run has succeeded on 8.10.0 and a test release has been signed on 10.x.
5. **Second wave.** After the merge, a reviewer agent checked the merged branch for cross-stream regressions. A follow-up implemented the per-tab session-data owner and cache, which both the architecture and UI streams had deferred ([ADR 0007](../adr/), branch `t3/cee29603`, merged).

6. **Review fixes applied by the orchestrator** (after the reviewer agent ran):
   - **Critical:** `sidebar.js` passed `openerTabId` in the `tabs.onUpdated` filter. Firefox rejects that name, so the sidebar never rendered and never registered the listener. The property is removed, the first render is requested before `addListener`, and a try/catch falls back to an unfiltered listener. A regression test validates the filter names, loads scripts in `sidebar.html` order and checks the first render. It failed before the fix.
   - `contextTabTree` rejects calls with neither a context ID nor a window ID.
   - Shift+Delete in the palette leaves the field alone when it has selected text.
   - README keyboard table corrected. `scripts/test.sh` uses `uv run --locked`. The report pins mermaid 11.4.1 with `securityLevel: "strict"`.
   - Stale statements in the decision docs, the security review and ADRs 0001 and 0003 corrected.
   - Not done: CI job for Python 3.10; reconciling `TreeNav.canPlace` with `tab-tree.js` (noted in ADR 0001); moving the older `test_actions.js` slice-based tests to captured listeners (noted in ADR 0003).

## Open questions that need you

- Approval-state unification in `action-access.js`: the approved state is written in 5 places. The architecture stream deferred it because the change is security-critical.
- Behaviour to confirm (testing): moving every tab out of a named window through the sidebar saves an `about:blank` placeholder into the context. The action API saves the context as empty instead.
- `bridge.request_api` always returns the read-only error, so the importer cannot send directly to Firefox. Decide whether to remove it or wire it up (python-tooling, security D-items). The Alfred workflow now uses the read-only pairing (`review.tabs`) and offers search only.
- The README examples put AMO secrets on the command line, which leaves them in shell history (security, deferred).
- UI changes are verified only in simulated pages. Check screen-reader output, Shift+F10 and the Menu key, forced colours, and drag-and-drop with 500+ tabs in real Firefox.
- The CI workflow has never run. Push the branch to check that the action versions resolve.
