# Testing and CI decisions

Context: the user was away when these decisions were made. Each one is recorded here for review. Nothing below has been agreed yet.

References considered. The repositories were checked on the day these decisions were made.

- Mozilla's [web-ext documentation](https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/) recommends running `web-ext lint` before submitting. It is the same addons-linter that AMO runs on upload. The documentation also recommends `web-ext run` for manual testing.
- [Sidebery](https://github.com/mbnuqw/sidebery) is a Vite, TypeScript and Vue project. `package.json` pins `web-ext` 10.8.0 and runs tests with `vitest`. It lints with ESLint and `vue-tsc`. On pull requests, GitHub Actions runs separate jobs for ESLint, type checks and tests.
- [Tree Style Tab](https://github.com/piroor/treestyletab) ships plain scripts with no bundler. A `Makefile` wraps ESLint and JSON linting, and `make install_hook` installs a pre-commit hook. Its GitHub Actions workflow builds the XPI on every push.

The common pattern is to put lint, tests and CI behind one local entry point, run separate CI jobs per check, and test against a fake `browser`. Context Tree adopts that pattern. It skips the parts that exist to support a build: bundlers, TypeScript, Vue test utilities and vitest's module mocking.

---

## 1. Shared simulated Firefox for background tests

**Decision.** Move the in-memory `browser` from `tests/test_actions.js` into `tests/helpers/firefox.js`. It provides `createFirefox()` for windows, tabs, session values, storage, recently closed tabs, containers and capturable events, plus fault injection. It also provides `loadBackground()`, which loads every script listed in `manifest.json` `background.scripts`, and `loadScript()` for page scripts. `test_actions.js` now uses the helper. Its assertions are unchanged.

**Rationale.** The old harness loaded `background.js` only up to its first `browser.tabs.onCreated.addListener` call. That silently skipped `import.js` and `undo.js`, and it left every event listener untested. The ongoing architecture refactor will break any test that depends on where in a file the listeners start. The helper records each listener on a `FakeEvent`, so the whole file loads. Tests can then fire `tabs.onCreated`, `tabs.onActivated` and `windows.onFocusChanged` as Firefox would. Reading the script list from `manifest.json` keeps the tests aligned with what Firefox actually loads.

**Alternatives.**
- Keep a copy of the fake in each test file. This is simple, but the copies drift and new tests have to start from scratch.
- Use `sinon-chrome` or `webextensions-api-fake`. These need npm dependencies. They also model API surfaces, not Firefox's window and tab state, which is where the behaviour under test lives.
- Use a module system (`export`/`import`) in the extension. That changes production code during a parallel refactor.

**Status.** Proposed – awaiting user review.

## 2. Test behaviour through public entry points

**Decision.** New tests call `request({v: 1, ...})` (the internal API used by the extension's pages), `reviewRequest({v: 2, ...})` (the socket API), or browser events. They check the resulting simulated browser state and `storage.local`. A function is called directly only when it is pure and has no other public path, such as `partitionTree`, `ageLabel`, `analyticsDayKey`, `SearchShortcuts.fromEvent` and the event-log summaries.

**Rationale.** These tests are meant to survive the architecture refactor. The API methods and their results are documented in the README, so they are stable. The internal helper names are not.

**Alternatives.** Unit-test each internal function. This gives finer diagnostics, but the tests break every time the code is restructured.

**Status.** Proposed – awaiting user review.

## 3. New coverage

**Decision.** Add these test files:

| File | Covers |
| --- | --- |
| `tests/test_tree.js` | `background.js` tree repair (duplicate IDs, cycles, missing parents), opener links from `tabs.onCreated`, `tab.place` (and the matching order in Firefox's tab strip), `tab.reparent`, `tab.fold`, `tab.open`, child promotion on close, folded-branch close, reopening a closed branch tab by tab, `tab.unload`, last-use tracking, recently closed tabs, `context.bind`, `context.switch`, `context.park`, preserved opening times, unknown methods |
| `tests/test_move_undo.js` | `move.js` `partitionTree`, moves into parked contexts, rollback after a failed native move or failed save, validation; `undo.js` restore in place, after reopening part of the branch, after parking, after closing a whole window, and no undo for unreopenable branches |
| `tests/test_import.js` | `import.js` ID remapping, group pages, labels, pins, selection, 12 validation failures, container matching, creation and ambiguity, socket refusal |
| `tests/test_review_access.js` | `review-access.js` pairing code, retry, expiry, digest checks, cancel and revoke, URL sanitising, ancestor promotion, tag parsing, protocol and method rejection |
| `tests/test_page_helpers.js` | `tab-age.js`, `analytics.js`, `search-preferences.js`, `events.js` summaries, `tab-links.js` Markdown escaping |

The JavaScript suite grows from 83 to 147 tests and runs in about 0.2 s. Spot mutation checks were run: removing child promotion, opener linking, undo positioning and move-rollback tree restore each caused a new test to fail.

**Alternatives.** Measure coverage with `node --test --experimental-test-coverage`. Node's coverage cannot see code that runs inside `vm` contexts, so it would report misleading numbers. It is not used.

**Status.** Proposed – awaiting user review.

## 4. Leave the page-script DOM fakes where they are

**Decision.** `test_bookmarks.js` and `test_settings.js` each keep their own small `Element` class.

**Rationale.** The two classes model different things. One models click and focus for the palette. The other models checklist queries for settings. Merging them would mean a larger fake DOM. The UI work running in parallel is also likely to edit these files. Only the background fake was truly duplicated.

**Alternatives.** Use `jsdom` or `happy-dom` as a dev dependency. This would be more faithful, but it adds the npm dependency tree this project avoids (see 6). Reconsider if page tests multiply.

**Status.** Proposed – awaiting user review.

## 5. One entry point: `scripts/test.sh`

**Decision.** `scripts/test.sh` runs `js`, `jslint` (Biome, see 9), `python`, `pylint` (ruff and mypy, added during integration) and `lint` in order. Name checks as arguments to run a subset (`scripts/test.sh js`). CI calls the same subcommands.

**Rationale.** It sits next to the existing `scripts/sign.sh`. It works without npm. Local runs and CI cannot drift apart, because the commands exist in one place.

**Alternatives.**
- npm scripts in `package.json` (see 6).
- A `Makefile`, as Tree Style Tab uses. `make` is less familiar for Python and uv users and adds nothing here.
- `just` or `task`. These are extra tools to install.

**Status.** Proposed – awaiting user review.

## 6. No `package.json`; pin web-ext through `npx`

**Decision.** Do not add a `package.json`. `scripts/test.sh lint` runs `npx --yes web-ext@10.8.0 lint --source-dir extension`. Override the version with `WEB_EXT_VERSION`.

**Rationale.** The tests need only Node's built-in `node:test`. web-ext is the only npm tool, and it brings hundreds of transitive packages. Sidebery lists web-ext as a dev dependency, pinned to the same 10.8.0. For this project, that would add `node_modules/`, a large lockfile, and Dependabot noise for one CLI. An exact `npx` pin gives the same lint behaviour for each version. `npx` caches the package after the first run.

**Alternatives.**
- A minimal `package.json` with `"devDependencies": {"web-ext": "10.8.0"}`, a lockfile, and `npm test` and `npm run lint`. This gives fully reproducible transitive versions and Dependabot updates. Prefer it if ESLint or jsdom are ever added.
- Add ESLint now. `web-ext lint` already runs addons-linter's JavaScript checks (unsafe assignments, `eval`, manifest validation). ESLint would mainly enforce style, so it was deferred. Biome now covers JavaScript lint and format (see 9).

**Follow-up for review.** `scripts/sign.sh` is pinned to `web-ext@8.10.0` (security review), while lint uses `10.8.0`. Signing therefore lints with a different addons-linter than CI. The versions were not unified because a signing change across major versions can't be verified without AMO credentials. Move `sign.sh` to the same pin after one manual signing run.

**Status.** Proposed – awaiting user review.

## 7. GitHub Actions workflow

**Decision.** `.github/workflows/ci.yml` runs three parallel jobs on `ubuntu-latest`: `js` (Node 22, tests and Biome), `python` (uv with Python 3.13), and `lint` (Node 22 and web-ext). The workflow uses `actions/checkout@v7`, `actions/setup-node@v7` and `astral-sh/setup-uv@v10.4.0`. setup-uv publishes no floating major tag. It triggers on pushes to `main`, on pull requests, and manually. Permissions are read-only, superseded runs are cancelled, and each job has a 10-minute timeout.

**Rationale.** Separate jobs show which area failed and run in parallel. The default `web-ext lint` exits non-zero only on errors. Today it reports zero errors and one warning: `data_collection_permissions` is newer than the minimum Firefox for Android version. Context Tree is desktop-only, so the warning does not block CI. `scripts/test.sh lint` also lints as AMO does for a listed add-on, and fails on anything but this warning and `update_url`.

**Alternatives.**
- Run the Python job on `macos-latest`. The native host supports only macOS, but the unit tests avoid the macOS-only installer. Linux runners are faster and cheaper. Switch if a platform-specific test is added.
- Use `--warnings-as-errors`. This would fail today on the Android warning. That needs either a manifest change (`gecko_android.strict_min_version`) or living with the failure, so it is left off.
- A Node version matrix. Local runs used Node 22 and 26, and both pass. One LTS version is enough for a project with no dependencies.
- Pin actions to commit SHAs. This is stronger supply-chain hygiene. Release tags were chosen for readability.

**Note.** The Python tooling work may add a `pyproject.toml`. If it does, update only `run_python` in `scripts/test.sh`. CI will follow.

**Status.** Proposed – awaiting user review.

## 8. Bugs found

**Decision.** No production code was changed. No new test exposed a defect. One behaviour may be surprising and is documented in a test rather than changed. Moving every tab out of a named window through the sidebar leaves an `about:blank` placeholder, and the source context then saves that blank tab. Moves through the action API save the context as empty instead. `test_move_undo.js` asserts the current behaviour so that any future change is a deliberate decision.

**Status.** Proposed – awaiting user review.

## 9. Biome for JavaScript lint and format

**Decision.** `scripts/test.sh jslint` runs a pinned Biome through `npx`, configured in `biome.json`. It replaces the earlier choice to defer ESLint (see 6). It enables the recommended correctness and suspicious rules plus `noUndeclaredVariables`, and checks formatting at width 120. Style rules, HTML and CSS are left out.

**Rationale.** `web-ext lint` does not report undeclared or unused variables, and Python already has the same checks through ruff. Biome is one package with no configuration plugins, so it fits the `npx` pin and needs no `package.json`.

Extension files are classic scripts that share globals (ADR 0003), but Biome analyses one file at a time:

- `biome.json` lists the shared names separately for background scripts and pages, so a page that calls a background function is still reported. `tests/test_biome_config.js` checks the lists against `manifest.json` and the declarations.
- `noUnusedVariables` is off in the files whose top-level functions are used only by other files. Unused local variables in those files are therefore not reported.
- `noRedundantUseStrict` is off. Biome assumes modules, but classic scripts need the directive.

**Alternatives.**
- ESLint with Prettier. ESLint can read `/* exported */` comments, which would keep the unused check in every file. It needs several packages and a `package.json`.
- A suppression comment on each shared function. This keeps the unused check for local variables, but adds 34 comments and hides a shared function that later becomes unused.

**Status.** Requested by the user.
