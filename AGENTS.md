# Firefox Context Tree

## Command palette

When adding or changing a user-facing action in a menu, button, or other control, add or update an equivalent command in the command palette. Use the same underlying operation and follow the palette's selection behavior.

## Local checks and pre-commit hook

[`hk.pkl`](hk.pkl) defines fast staged-file lint and format checks (Biome for JS, Ruff for Python, `cargo fmt --check` for `native-rs/`) using the pinned tools in `mise.toml`. Run `mise exec -- hk check` (or `mise exec -- hk fix` to apply formatting/safe fixes), install the git hook with `mise exec -- hk install`, and run the full check suite with `mise exec -- scripts/test.sh`.

## Real Firefox

Tests never start Firefox or Chrome on macOS: many launches make the Mac unusable. Everything that needs a real browser runs in the Linux VM, through `node tests/e2e/vm.mjs` (scenarios, with `--browser chrome` those of the Chrome build, and the benchmark) or `node tests/desktop/desktop.mjs` (a whole desktop). `drive.mjs` and `bench.mjs run` refuse to run on macOS; never work around that. Agents don't run `web-ext run`, and run `scripts/try.sh` only when the user asks for it: both open a Firefox on the user's screen. The VM can't show macOS shortcuts, fonts, or menus, so report those as not verified.

## Naming (issues, commits, and PRs)

Use [Conventional Commits](https://www.conventionalcommits.org/) style (`type(optional-scope): concise lowercase description`, e.g. `feat:`, `fix:`, `docs:`, `refactor:`, `ci:`, `chore:`) for all commit messages, pull request titles, and GitHub issue titles.

## Attribution

Never mention Claude or any AI agent in commits, PR descriptions, or issues (no author attribution, no `Co-Authored-By`, no "Generated with" footers).
