# Contributing to Context Tree

## Prerequisites

- **Firefox** (for manual testing)
- **[mise](https://mise.jdx.dev/)**, which installs the rest at the versions in [`mise.toml`](mise.toml): Node.js, Python with uv, Rust with `rustfmt` and `clippy`, biome, web-ext, actionlint and hk, plus zig, cargo-zigbuild and GoReleaser for release builds. CI and the release workflow use the same file.

```sh
mise install
```

Then run commands through mise (`mise exec -- scripts/test.sh`), or [activate it in your shell](https://mise.jdx.dev/getting-started.html#activate-mise) so the pinned tools are on `PATH` inside the checkout. mise and Renovate only take a release once it is 7 days old. Renovate opens the update PRs, for `mise.toml` as well as GitHub Actions, npm, Cargo and uv (see [`renovate.json`](renovate.json)).

## Test in a temporary Firefox profile

This section is for a person who looks at the extension by hand. Agents don't run `web-ext run`, and run `scripts/try.sh` only when the user asks for it; their own checks run in [the Linux VM](#end-to-end-checks-in-real-firefox).

Run from the repository root:

```sh
mise exec -- web-ext run --source-dir extension
```

`web-ext` launches a separate Firefox window with the local extension loaded into a fresh profile, leaving your regular Firefox profile untouched. Saving a file under `extension/` reloads the add-on automatically; press **R** in the terminal to reload manually, or **Ctrl+C** to stop.

`web-ext` looks for release Firefox. With only Developer Edition installed, add `--firefox=deved`.

To keep your test contexts between runs, use the profile made for that:

```sh
scripts/try.sh                    # this checkout
scripts/try.sh ../other-worktree  # another checkout, same profile
```

It installs the checkout's extension in a separate Developer Edition or Nightly profile, next to your everyday Firefox. Quit and run it again after changing code. See `.agents/skills/try-extension/SKILL.md`.

If you prefer an existing test profile, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `extension/manifest.json`.

### Manual smoke checklist

Open **Context Tree** from Firefox's sidebar menu and verify:

1. Click the pencil at the top of the sidebar and save a context name. Confirm both the sidebar and Firefox's sidebar header update. Rename it, press **Esc** while editing, and confirm the previous name stays. Click a tab row and press **/** to confirm search receives focus.
2. Open enough tabs to scroll. Right-click a tab → **Pin tab**, scroll down, and verify its shortcut stays pinned below the header. Right-click the shortcut → **Unpin tab**. Drag the sidebar as narrow as Firefox allows and confirm that pinned tabs and the actions of selection mode are icons with tooltips, that a top-level tab with a note that plays sound still shows about 12 characters of its title and its **×** in the default density, also while a scrollbar takes up width, and that no button label wraps in the rename, note and move dialogs. Switch to a tab whose row is out of view with **Ctrl+Tab** and confirm the list scrolls to it.
3. Visit two pages in one tab, right-click it → **Duplicate tab**, and press **Back** in the copy to verify history is preserved. Duplicate a tab with child tabs and verify that the copy sits after the last of them in Firefox's tab bar too.
4. Click **+ New tab** after the last row and verify it opens and selects a new tab.
5. Open the command palette (**Control+Command+K** / **Alt+K**) and try **New tab**, **New tab below**, **Reload tab**, **Mute tab**, **Reopen closed tab**, **Duplicate tab**, **Pin tab** then **Unpin tab** (only the one that applies is listed), **Rename this context**, **Park context** (in a named and an unnamed window; also click the sidebar's park button in an unnamed window, which asks for a name first), and **Select tabs in the sidebar** (both with a sidebar selection and with the active tab alone). With one tab selected in the sidebar, run **Add note…** and **Unload tab** and confirm they act on that tab, then run **Select visible tabs** and **Choose sidebar density…** and confirm the sidebar changes.
6. Right-click a tab → **Move tab to…**, type part of a context name, highlight the context with **Up** or **Down** if it is not highlighted already, press **Enter**, and confirm the tab moved. Reopen it, type a name that matches nothing, and confirm the only choice is **New context “…”** with that name. Type this context's own name instead, confirm **Move** is disabled when no other context matches, and close the dialog with **Esc**.
7. In **Settings → Shortcuts**, press the key shown for **Search tabs** and confirm the palette opens on **Tabs**; close it, click the toolbar button, and confirm it opens on **Contexts**. View two tabs, press **Control+Command+U** / **Alt+U** on a page and in a text field, and confirm it goes back and forth between them and types nothing.
8. In the palette, type `#` + query, press **→** on a tab, try **Move to…**, step back with **←**, and close it with **Esc**. Turn on **Parked contexts**, hover a parked tab's result, and confirm its **×** doesn't cover the age badge; click it and confirm the palette says "Removed 1 tab from “…”." with the context's name. Type `@`, press **→** on another context, and rename it.
9. Run **Toggle sidebar** from the palette with **Enter** and with the mouse, and confirm the sidebar hides and shows. Open Firefox's bookmarks sidebar, press **Control+Command+S** / **Alt+Shift+L**, and confirm Context Tree replaces it. Press the key again and confirm the sidebar hides.
10. Have a paired client propose a batch (`context-tree apply`). Confirm that the toolbar button shows **1** in every window, also when Firefox is full screen, and that hovering says a request is waiting. Click the button, then the line about the request, and confirm the approval screen opens. Reject the request and confirm the number goes away. Run **Approve action** in a named window. Confirm the approval screen opens in its own window, the sidebar of the named window shows no new tab, and running the command again focuses the same window. Run **Action event log**, click **Review pending actions**, and confirm it focuses that window too.
11. Press **Shift+F10** on a tab in a short window and confirm **End** scrolls the menu to **Reopen closed tab**. Close a tab, choose **Reopen closed tab**, and confirm it returns to its place in the tree. Right-click a parent → **Close branch**, choose **Reopen closed tab** until every tab is back, and confirm the branch is whole, in the same order in the sidebar and in Firefox's tab bar. Close the branch again, run **Undo close branch**, press **Ctrl+Shift+T** (**Command+Shift+T** on macOS), and confirm no tab of the branch opens a second time. Close a parent with **Ctrl+W** (**Command+W** on macOS), confirm its children move under its parent, then reopen it and confirm they go back under it, in the same order in the sidebar and in Firefox's tab bar. Close the parent again, move one child above the other with **Alt+Shift+Up** (**Option+Shift+Up** on macOS), reopen the parent, and confirm both go back under it in the new order. In a window whose tabs are one branch, **Close branch**, **Undo close branch**, press **Ctrl+Shift+N** (**Command+Shift+N** on macOS), and confirm no second copy of the window opens. Do it again in the other order (**Close branch**, **Ctrl+Shift+N**) and confirm the palette no longer lists **Undo close branch**. Focus the current tab's row, press **Delete** (**⌫** on a Mac), and confirm that **Command+Z** / **Ctrl+Z** brings the tab back without a click, and that the next arrow key moves in the list. Close the current tab from the palette and confirm that you can go on typing there.
12. Right-click a pinned tab → **Rename tab…**, save a short name, and confirm the row and the pinned shortcut show it and hovering shows the page title. Search the sidebar for a word of the page title, then choose **Use page title** in the dialog. If you have a group page imported from Sidebery, rename it and confirm its heading and Firefox's tab title change too. Play a video in a tab, confirm its row shows a speaker, click it, and confirm Firefox's tab strip shows the tab muted. Unmute it from the palette and confirm the sidebar's "Muted 1 tab." message goes away; any other message goes away by itself after about 8 seconds. Search `#` in the palette and confirm the playing tab's result shows the same speaker.
13. With the sidebar open, go to **Settings → Appearance**, pick **Compact**, then **Comfortable**, and turn on **Show lines between tabs**. Confirm the sidebar panel changes after each click without reopening it. Restore **Default** and turn the lines off. Click a tab with child tabs and confirm that they stay, click it again and confirm that they hide, and again that they show. Double-click such a tab from another tab and confirm that its child tabs stay. Change **Collapse button** and confirm that the site icons of top-level tabs stay in one column.
14. Add a note to a tab and to a nested tab. Turn on **Settings → Appearance → Always show notes** with the sidebar open and confirm both notes appear under their rows without note icons, and that the tab menu has no **Show note**. Make one note longer than three lines, click **more** and **less** under it, drag the sidebar narrower and wider, and confirm the control is there only when lines are hidden. Run **Hide all notes** from the palette and confirm the notes and their icons return to hidden. Add a context note with a web address, click the note button and confirm that the note opens under the toolbar, that clicking the address opens one new tab, and that **Hide context note** in the palette closes the note.
15. Turn off **Settings → Tabs and contexts → Ask before parking a context**. In a context window, type into a page that warns before closing (for example, a GitHub comment box), then click the sidebar's park button. Confirm Firefox asks before leaving the page, choose **Stay on page**, and confirm the window stays open, the sidebar says the tabs were saved but the window is still open, and the sidebar and palette keep working. Turn the setting back on with **Ask before parking** in the palette.
16. Right-click a tab with children → **Add to new group…**, name it, and confirm that Firefox's tab bar shows the same group in the same color. Drag another tab onto the group's name and one to the group's bottom edge, and confirm that the whole group lights up first and that neither becomes a child. Drag one out just below the group, and drag the group's name past a tab. Rename and collapse the group from Firefox's tab bar and confirm the sidebar follows. Add a group note, run **Close group** and then **Undo close branch** from the palette, park and reopen the context, and confirm the group is back with its note each time.
17. Right-click a tab → **New tab in container…** → **Work** and confirm that the new tab has Work's icon in the sidebar and Work's color in Firefox's tab bar. Give a tab a note and a child, choose **Reopen in container…**, and confirm that it keeps its place, note, and child. Create a container in Firefox, park a context with a tab in it, delete the container, reopen the context, and confirm that the tab opens without a container and the sidebar says so.
18. In a new profile, install a signed build, or an `.xpi` in Developer Edition with `xpinstall.signatures.required` off. Confirm that **Getting started** opens once, that naming the window, opening a link in a new tab, dragging a tab and parking check their steps, and that a restart of Firefox does not open the page again. A temporary add-on (`web-ext run`, `about:debugging`) never opens it: use **Settings → Getting started → Show the steps**.
19. In a new profile, pair a tool (`context-tree pair test`) and click **Approve**. Confirm that Firefox asks about browsing activity and website content, that **Deny** leaves the request waiting and says why, and that **Allow** pairs the tool. Then turn both off under **Permissions and data** in Firefox's Add-ons Manager, and confirm that `context-tree contexts --client test` fails with an error that names Settings, and that **Allow in Firefox…** there makes it work again.

> **Command palette rule:** When adding or changing any user-facing action in a menu, button, or other control, add or update an equivalent command in the command palette using the same underlying operation (see [`AGENTS.md`](AGENTS.md)).

## Automated checks

Run the full suite:

```sh
scripts/test.sh
```

Or run individual checks by name, e.g. `scripts/test.sh js python`:

| Check | Command | Requirements |
| --- | --- | --- |
| `js` | `node --test tests/*.js` | Node.js |
| `js-closing` (opt-in, CI runs it) | `CT_ANIMATED_CLOSES=1 node --test tests/*.js`: a tab that a test closes stays in the strip for a while, as with Firefox's closing animation | Node.js |
| `jslint` | `biome check --error-on-warnings` | biome |
| `python` | `PYTHONPATH=bridge:tests uv run --locked python -m unittest discover -s tests` | Python, uv |
| `pylint` | `uv run ruff check`, `uv run ruff format --check`, `uv run mypy` | Python, uv |
| `lint` | `web-ext lint --self-hosted --source-dir extension`, then `scripts/build-listed.sh --check` | web-ext, Node.js |
| `rust` (opt-in) | `cargo fmt --check`, `cargo clippy`, `cargo test` and `cargo build --release` in `native-rs/`, then the Python contract, MCP, Alfred and install-script tests against the release binary | Rust, Python, uv |

All of them come from `mise.toml`.

`rust` is not part of the default run. The Python tests of the binary skip when `native-rs/target/release/context-tree` is missing, so run `scripts/test.sh rust` after changing `native-rs/`, `alfred/` or `scripts/install.sh`. CI runs it as its own job.

### Pre-commit hook

[`hk.pkl`](hk.pkl) configures fast staged-file lint and format checks using [hk](https://hk.jdx.dev/) and the pinned tools in `mise.toml`:

- JavaScript: `biome check --error-on-warnings` on staged files covered by `biome.json`
- Python: `uv run --locked ruff check` and `uv run --locked ruff format --check` on staged `.py` files
- Rust: `cargo fmt --check` when `native-rs/` `.rs` files are staged

Install the git hook once per checkout (or pass `--global` on Git 2.54+ to enable `hk` across repositories):

```sh
mise exec -- hk install
```

`HK_MISE=1` in `mise.toml` configures the installed hook to invoke `mise x`, so the pinned tools are used even when `mise` is not activated in the shell. You can also run the same checks or apply safe fixes on demand:

```sh
mise exec -- hk check        # check modified files
mise exec -- hk check --all  # check all files
mise exec -- hk fix          # apply formatting and safe fixes
```

To skip the hook for a single commit, run `HK=0 git commit` (or `git commit --no-verify`).

### The native host (`context-tree`)

`native-rs/` is one Rust binary: the native messaging host Firefox starts, the command line, the MCP server (`context-tree mcp`, behind the default `mcp` feature) and the Alfred backend. Build it and register your build with Firefox:

```sh
(cd native-rs && cargo build --release)
native-rs/target/release/context-tree setup
native-rs/target/release/context-tree doctor
```

`setup` points Firefox at the binary it runs from, so run it again with the released binary (`context-tree setup`) to switch back. `tests/bridge_fixture.py` plays a fake extension over native messaging, so the contract tests need no Firefox.

The local API's schema is `api/v3.schema.json`, and `api/README.md` describes the transport. After editing the schema, regenerate the extension's copy and run the schema tests:

```sh
node scripts/api-schema.js
scripts/test.sh js python
```

Update `docs/src/content/docs/reference/api.mdx` when a method, field or error code changes, and `internal-api.mdx` beside it for the methods of the extension's own pages.

To build the Alfred workflow from a checkout, run `scripts/alfred.sh --open`. Releases attach the same `Firefox-Contexts.alfredworkflow`.

### End-to-end checks in real Firefox

`tests/e2e/` drives the unpacked extension in a headless Firefox with a fresh profile over WebDriver BiDi, and saves screenshots and console errors. Run it in a container:

```sh
node tests/e2e/vm.mjs doctor                               # what is missing
scripts/test.sh e2e                                        # smoke scenario
node tests/e2e/vm.mjs run path/to/scenario.mjs --out DIR
node tests/e2e/vm.mjs run --all                            # every scenario, about 12 minutes
```

On macOS this needs Colima and the Docker command (`brew install colima docker`). `vm.mjs` creates and starts a Linux VM of its own, the Colima profile `ct-test` (up to 6 CPUs and 12 GB of memory, 40 GB of disk), and leaves your other Colima profiles, Docker context and containers alone. `colima stop ct-test` frees its memory. On Linux it uses the local Docker. The first run builds an image and the native host, which takes a few minutes; after that a short scenario takes about 5 seconds. Each run copies this checkout, with uncommitted changes, into a container of its own, so worktrees don't get in each other's way. At most two runs have a browser at the same time; others wait.

`--browser chrome` runs the scenarios of the experimental Chrome build in Chromium, in the same VM and by the same rules. See [`chrome/README.md`](chrome/README.md#testing).

Each change to an image's files leaves the old image, about 2 GB, in the VM. `node tests/e2e/vm.mjs clean` removes the old images of the harness, the Chrome scenarios and the desktop, and nothing else: it keeps this checkout's images, those a container uses, and every image of another project.

`e2e` is opt-in and not part of the default `scripts/test.sh` run. See `.agents/skills/verify-extension/SKILL.md` for writing scenarios.

**No test starts Firefox on macOS.** Many launches in a row hang macOS's `launchservicesd`, and with it the whole Mac. `tests/e2e/drive.mjs` and `tests/perf/bench.mjs run`, which start Firefox on the computer they run on, are what runs inside the container and in CI, and they refuse to run on macOS. The VM can't show macOS shortcuts, fonts, or menus. For a check that needs those, prefer opening Firefox by hand (`scripts/try.sh` or `web-ext run`, which are for people and not affected). A person who really has to run a scenario on a Mac finds out how in `tests/e2e/guard.mjs`.

### Agent desktop

`tests/desktop/` runs Firefox Developer Edition and the extension on a Linux desktop in a disposable container. Agents operate the whole window with real mouse and keyboard input, including the sidebar panel, toolbar popup, shortcuts, and Firefox's own menus, which the end-to-end harness cannot reach. It needs the same things as the end-to-end checks and, on macOS, runs in the same VM:

```sh
node tests/desktop/desktop.mjs             # list the commands
node tests/desktop/desktop.mjs start --view   # also prints a local URL for watching
scripts/test.sh desktop                    # check the desktop itself, and the keyboard after closing a tab
```

It is for agent and exploratory testing, not CI. See `.agents/skills/explore-in-desktop/SKILL.md`. `policies.json` turns off updates of the extension; otherwise Firefox replaces the checkout's `0.0.0` with the published release about 30 seconds after it starts. Commands that read the screen fail if the installed files are not the ones the session started with. The next start rebuilds the image after any file in `tests/desktop/image` changes.

**Updating Firefox.** The desktop image, the end-to-end image (`tests/e2e/image`) and the nightly benchmark (`.github/workflows/perf.yml`) install the same Firefox Developer Edition build with `tests/desktop/image/install_firefox.sh`. It refuses a tarball whose SHA-256 differs from the one committed in `tests/desktop/image/firefox.sha256`, which pins the version and one hash per architecture (`x86_64` for CI, `aarch64` for containers on arm64 hosts such as Apple silicon). To bump it, replace both lines in one PR:

```sh
v=164.0b1  # the new version
base="https://download-installer.cdn.mozilla.net/pub/devedition/releases/$v"
curl -fsSL "$base/SHA256SUMS" | grep -E "  linux-(x86_64|aarch64)/en-US/firefox-$v\.tar\.xz$" > tests/desktop/image/firefox.sha256
```

Then check those hashes before committing them: download the two tarballs and compare `sha256sum`, and verify `SHA256SUMS.asc` with Mozilla's release signing key (`gpg --verify SHA256SUMS.asc SHA256SUMS`). Say in the PR how you checked them. `tests/test_firefox_pin.js` checks that both lines pin the same version. A new Firefox shifts every benchmark metric (see `.agents/skills/measure-performance/SKILL.md`).

GitHub Actions runs the default checks on every push to `main` and every pull request (`.github/workflows/ci.yml`).

### Architecture & testing notes

- **JavaScript lint and format**: Biome checks the JavaScript in `extension/`, `scripts/` and `tests/`, using `biome.json`. When `jslint` fails, it prints the command that applies formatting and safe fixes. Extension scripts share globals across files, which Biome cannot see. When a script starts using a function or constant from another file, add the name to `globals` in the background or page override. If Biome reports a shared function as unused in the file that declares it, add that file to the last override. `tests/test_biome_config.js` fails when a listed global no longer exists.
- **Python dependencies**: Python is left for the Sidebery importer and the tests. `uv run` installs the `dev` dependency group from `pyproject.toml` (`lz4`, `jsonschema`, `ruff`, `mypy`) into `.venv`. `bridge/sidebery.py` keeps its dependency in a PEP 723 header, so `uv run bridge/sidebery.py` runs in an isolated environment.
- **JavaScript test harness**: Tests load the extension's plain scripts into a Node `vm` context without launching Firefox. `tests/helpers/firefox.js` provides the simulated WebExtensions browser (`createFirefox`) and loads background scripts in `manifest.json` order (`loadBackground`). Test behavior through the public entry points (`request()` for the internal API, `socket()` for protocol 2, `tests/helpers/native.js` for protocol 3, and captured browser events). Page scripts load via `loadScript` with only the globals they need.
- **Fixtures**: Tests use synthetic Firefox session records. Keep real browser archives and converted files outside the repository.
- **Keyboard shortcuts**: Firefox doesn't reserve extension shortcuts, so a page sees the keydown first. When a default is also a website's shortcut, a site that handles the key takes it from the extension, and one that doesn't loses it to the extension. Either way one side loses. Before choosing or changing one (`manifest.json` commands or in-page keys), check it on each OS against Firefox, the OS, and popular web apps such as GitHub, Google Docs, Gmail, Slack, Notion, Figma, Jira and VS Code for the Web, using their shortcut docs. The shortcut gotcha in `.agents/skills/verify-extension/SKILL.md` has the list. `tests/test_shortcuts.js` records the clashes found so far.
- **Terminology & internal docs**: See [`GLOSSARY.md`](GLOSSARY.md) and [`contribute/`](contribute/) (`adr/`, `architecture/`, `decisions/`, `security/`).

## Translations

The extension ships English (`en`, the default) and Polish (`pl`). Firefox picks the language from its own UI language and falls back to English. Messages live in `extension/_locales/<lang>/messages.json` and are edited by hand. The decisions are in [`contribute/decisions/i18n.md`](contribute/decisions/i18n.md).

- Pages load `i18n.js` before their other scripts. In HTML, `data-i18n` sets an element's text, and `data-i18n-title`, `data-i18n-aria-label`, and `data-i18n-placeholder` set those attributes. `data-i18n-keywords` sets the words that find a block in Settings' search, besides the start of any title in it; words from the middle of a title find it only when nothing else matches. Every setting's row in `options.html` has `data-search`, so the search finds it. In scripts, `t("key", subs)` returns a message. It takes marks that reorder text out of `subs`, and isolates right-to-left ones. In a question that deletes, parks or approves something, use `showNamed` or `appendNamed`, which also show where a title or name ends.
- Counts use `tp("key", count, subs)`. Each plural message has one key per plural category of the language, such as `key_one` and `key_other` in English or `key_one`, `key_few`, `key_many`, and `key_other` in Polish. The formatted count is `$1`.
- Dates, times, numbers, and tab ages use `Intl` with the browser's UI language.
- Background errors keep their English text for the CLI and the local socket. Replies to the extension's own pages also carry a stable `code` and `params`, defined in `extension/errors.js`, and the pages show the matching `error_<code>` message. A count goes first in `params`, as a number, and picks the plural form.

To add a language, copy `extension/_locales/en` to `extension/_locales/<lang>`, translate each `message`, and give every plural message the categories that `new Intl.PluralRules("<lang>").resolvedOptions().pluralCategories` lists. Keep the placeholders. `tests/test_i18n.js` checks that every locale has the same messages and placeholders, that pages use only existing messages, and that page markup has no untranslated text.

## Documentation site

User documentation lives in `docs/src/content/docs/` and is built with [Astro Starlight](https://starlight.astro.build/).

```sh
npm --prefix docs install
npm --prefix docs run dev     # local dev server
npm --prefix docs run build   # production static build -> docs/dist/, then checks its Markdown output
```

The build also publishes every page as Markdown, at the page's URL with `.md` in place of the trailing slash (`/guides/command-palette.md`, and `/index.md` for the landing page). `/llms.txt` lists them in sidebar order, and `/llms-full.txt` contains them all. New pages are included automatically; drafts are not.

The pictures of the product come from a scenario. After a change to how something looks, take them all again with `node scripts/docs-screenshots.mjs` (it runs in the Linux VM) and look at each one. The same command makes the pictures of the store listing. See `.agents/skills/update-docs-screenshots/SKILL.md`.

When a page or a heading moves or gets another name, add its old address to `docs/src/moved.js`, so that old links still work. `docs/tests/old-links.test.js` checks them against `old-anchors.json`; add the addresses of new pages there once they are published.

Anything that changes what is stored, or what tools can read, also goes on `docs/src/content/docs/help/privacy.mdx`.

A new or renamed setting also goes on `docs/src/content/docs/reference/settings.mdx`; `tests/test_docs_settings.js` fails until it is there.

A page that uses a component or JSX expression without a Markdown conversion fails the build. Add the component to `COMPONENTS` in `docs/src/markdown/convert.js`, with a case in `docs/tests/convert.test.js`.

## Releases

Releases are cut from annotated `vX.Y.Z` tags. `extension/manifest.json` on `main` keeps the placeholder version `0.0.0`; the release workflow stamps the tag's version into its own checkout before signing, so releases never commit back to `main`.

Every signed build must keep `browser_specific_settings.gecko.update_url` in `extension/manifest.json` (verified by `tests/test_release.js`).

This repository was called `firefox-context-tree` before. Versions released under that name look for updates at `https://pimlock.github.io/firefox-context-tree/updates.json`, and nothing can change that in an installed copy. The folder `firefox-context-tree/` in the repository [`pimlock/pimlock.github.io`](https://github.com/pimlock/pimlock.github.io) serves that address, with the install script and redirects for the docs. Keep it alive for good, and keep the release that its `updates.json` lists first:

- Never set a custom domain on that site: the old address would redirect to another domain.
- Never delete that repository or the folder.
- Never create another repository called `firefox-context-tree`: GitHub's redirects from the old name would stop, and a site in it would replace the old address.

### Tag via GitHub Actions (recommended)

Run **Actions → Tag release → Run workflow** on `main`:

- **`auto`** (default) computes the next version from Conventional Commits since the last tag:
  - Breaking change (`feat!:` or `BREAKING CHANGE:`) bumps major (or minor before `1.0.0`).
  - `feat:` bumps minor.
  - Anything else bumps patch.
- You can also choose `patch`, `minor`, or `major` explicitly.

The workflow tags `main` via `scripts/release.sh` and explicitly dispatches `.github/workflows/release.yml`.

### Tag locally

On a clean `main` matching `origin/main`:

```sh
scripts/release.sh X.Y.Z --push   # or auto, patch, minor, major
```

Without `--push`, the script creates the annotated tag locally and prints the push command. Versions must be plain `X.Y.Z` integers newer than all previous `v*` tags (Firefox rejects suffixes like `-beta`, and AMO refuses to sign a version twice).

### Release pipeline (`.github/workflows/release.yml`)

1. **Checks**: Verifies the tag is newer than earlier tags and runs `scripts/test.sh`.
2. **Sign on AMO**: Runs in the `release` environment (`WEB_EXT_API_KEY`, `WEB_EXT_API_SECRET`) with read-only repo access. Stamps the version, runs `scripts/sign.sh` (linting without secrets), waits up to 10 minutes for AMO approval, downloads the signed `.xpi` via `scripts/amo.js`, and verifies AMO's SHA-256. Re-runs collect an already-uploaded version instead of re-uploading.
3. **Publish**: Runs only after AMO approval (write access, no AMO secrets). Publishes the GitHub Release with the signed `.xpi`, `SHA256SUMS`, and generated notes, then prepends the version to `updates.json` on `gh-pages`.
4. **Release the context-tree binary**: runs after Publish succeeds, in the tag run or in the later `collect_only` run, so the binary and the cask never point at a release whose extension AMO may still reject. It runs `scripts/test.sh rust`, then GoReleaser (`native-rs/.goreleaser.yaml`) builds the binary for macOS and Linux (amd64 and arm64), attaches the archives, `checksums.txt` and `Firefox-Contexts.alfredworkflow` to the same release, and updates the `pimlock/homebrew-tap` cask. `scripts/install.sh` installs from these archives.

If AMO holds a version for human review, the run finishes cleanly without publishing, and `.github/workflows/collect.yml` (**Collect signed release**) checks every 6 hours (or on manual dispatch) and re-runs `release.yml` with `collect_only: true` once approved. If AMO rejects a version, cut a new patch release.

To retry a failed run, open **Actions → Release → Run workflow** and select the tag under **Use workflow from**.

### Build for the add-on store

Releases are signed as *unlisted*: they carry `update_url` and update from GitHub Pages. A build that addons.mozilla.org lists and updates itself may not have `update_url`. This makes one from the checked-out release, without changing the checkout, and lints it by the rules for listed add-ons. AMO takes a version number once over both channels, so give the build a number that no release has. With 100 at the end, **Tag release** won't pick the same one later:

```sh
git switch --detach v0.32.0          # the code of this release
scripts/build-listed.sh v0.32.100    # dist/context_tree-0.32.100-listed.zip
```

It stops when files in `extension/` have uncommitted changes. It uploads nothing, and the release workflow does not use it.

### One-time repository setup

Under **Settings → Environments**, create a `release` environment restricted to `v*` tags (optionally with required reviewers) and add `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` from <https://addons.mozilla.org/developers/addon/api/key/>. The binary release also needs `HOMEBREW_TAP_TOKEN` (write access to `pimlock/homebrew-tap`), and optionally `MACOS_SIGN_P12`, `MACOS_SIGN_PASSWORD`, `MACOS_NOTARY_ISSUER_ID`, `MACOS_NOTARY_KEY_ID` and `MACOS_NOTARY_KEY` to sign and notarise the macOS builds.

### Manual signing

Check out the tag, stamp the version, export your AMO credentials in your environment (avoiding inline secrets in shell history), and run `scripts/sign.sh`:

```sh
node scripts/release.js stamp vX.Y.Z
scripts/sign.sh
```

`sign.sh` refuses `0.0.0`, waits up to 15 minutes, and writes the signed `.xpi` to `dist/`. If AMO holds the version, collect it later with:

```sh
node scripts/amo.js collect X.Y.Z dist/context_tree-X.Y.Z.xpi
```

Then update `updates.json` on `gh-pages`:

```sh
node scripts/release.js add-update updates.json X.Y.Z <release-asset-url> <sha256>
```
