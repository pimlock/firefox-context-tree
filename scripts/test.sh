#!/usr/bin/env bash
# Run Context Tree's checks. With no arguments, runs every check in order.
#   scripts/test.sh            # js, jslint, python, pylint, lint
#   scripts/test.sh js python  # only the named checks
#   scripts/test.sh js-closing # opt-in, CI runs it: js again, with every tab that a test closes kept in the strip for a
#                              # while, as Firefox's closing animation does
#   scripts/test.sh rust       # opt-in: context-tree fmt, clippy and unit tests, then the contract, MCP and Alfred
#                              # tests against the release binary (python skips those when the binary is not built)
#   scripts/test.sh e2e        # opt-in: drives the extension in a real Firefox in a Linux container (needs Docker)
#   scripts/test.sh desktop    # opt-in: drives the whole Firefox window in a Linux container (needs Docker)
#   scripts/test.sh chrome     # opt-in, experimental: the Chrome build's unit tests, then a build (needs rsvg-convert)
#   scripts/test.sh chrome-e2e # opt-in, experimental: the Chrome scenarios in Chromium in a Linux container (needs Docker)
# CI calls the same subcommands, so local and CI runs stay identical.
# Tools and their versions come from mise.toml: run `mise install` once, then run this through mise
# (`mise exec -- scripts/test.sh`) or from a shell where mise is activated.
set -euo pipefail
cd "$(dirname "$0")/.."

# Stops with a hint when a tool from mise.toml is not installed.
need() {
  command -v "$1" >/dev/null || {
    echo "$1 is missing. Install the pinned tools with \`mise install\`, then run \`mise exec -- scripts/test.sh\`." >&2
    exit 127
  }
}

run_js() {
  echo "==> JavaScript tests (node --test)"
  node --test tests/*.js
}

run_js_closing() {
  echo "==> JavaScript tests with Firefox's closing animation (node --test)"
  CT_ANIMATED_CLOSES=1 node --test tests/*.js
}

run_jslint() {
  need biome
  echo "==> JavaScript lint and format ($(biome --version))"
  biome check --error-on-warnings || {
    echo "To apply formatting and safe fixes: mise exec -- biome check --write" >&2
    return 1
  }
}

run_python() {
  echo "==> Python tests (unittest)"
  PYTHONPATH=bridge:tests uv run --locked python -m unittest discover -s tests
}

run_pylint() {
  echo "==> Python lint, format and types (ruff, mypy)"
  uv run --locked ruff check
  uv run --locked ruff format --check
  uv run --locked mypy
}

run_lint() {
  need web-ext
  echo "==> web-ext lint (web-ext $(web-ext --version))"
  # --self-hosted: the add-on ships its own update_url (GitHub Pages), which AMO-hosted add-ons may not.
  web-ext lint --self-hosted --source-dir extension
  echo "==> web-ext lint as addons.mozilla.org runs it for a listed add-on"
  # update_url leaves with the build for the listed track. The warning is about Firefox for Android, which Context Tree
  # does not support.
  local listed
  listed=$(web-ext lint --output json --source-dir extension || true)
  node -e '
    const {errors, warnings} = JSON.parse(process.argv[1]);
    const other = [...errors, ...warnings].filter(
      ({code}) => !["MANIFEST_UPDATE_URL", "KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION"].includes(code),
    );
    for (const {code, file, line, message} of other) console.error(`${code} ${file ?? ""}:${line ?? ""} ${message}`);
    process.exit(other.length ? 1 : 0);
  ' "$listed"
  echo "==> Firefox package holds exactly the tracked files in extension/"
  local artifacts
  artifacts=$(mktemp -d)
  web-ext build --source-dir extension --artifacts-dir "$artifacts" >/dev/null
  if ! diff -u <(git ls-files extension | sed 's|^extension/||' | sort) \
    <(unzip -Z1 "$artifacts"/*.zip | grep -v '/$' | sort); then
    rm -rf "$artifacts"
    echo "The package differs from extension/ (+ in the package only, - in git only)." >&2
    return 1
  fi
  rm -rf "$artifacts"
}

run_rust() {
  echo "==> context-tree (cargo fmt, clippy, test; contract, MCP, Alfred and install.sh tests against the release binary)"
  (cd native-rs && cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings \
    && cargo clippy --all-targets --locked --no-default-features -- -D warnings \
    && cargo test --locked && cargo build --release --locked)
  CONTEXT_TREE_BIN=native-rs/target/release/context-tree PYTHONPATH=bridge:tests uv run --locked python -m unittest \
    tests.test_bridge_contract tests.test_mcp tests.test_alfred tests.test_install_script
}

run_e2e() {
  echo "==> End-to-end smoke in real Firefox in a Linux container (tests/e2e)"
  node tests/e2e/vm.mjs run smoke
}

run_desktop() {
  echo "==> Agent desktop smoke, Esc in the palette, the keyboard after closing a tab, and a still mouse over the sidebar, in a Linux container (tests/desktop)"
  node tests/desktop/smoke.mjs
  node tests/desktop/palette-esc.mjs
  node tests/desktop/keyboard-after-close.mjs
  node tests/desktop/still-mouse-sidebar.mjs
}

run_chrome() {
  echo "==> Chrome build, experimental (tests/chrome unit tests, chrome/build.mjs)"
  node --test tests/chrome/test_*.mjs
  local out
  out=$(mktemp -d)
  node chrome/build.mjs --out "$out/chrome" >/dev/null
  rm -rf "$out"
}

run_chrome_e2e() {
  echo "==> Chrome scenarios in Chromium, experimental (tests/chrome)"
  node tests/e2e/vm.mjs run --browser chrome --all
}

checks=("$@")
[ ${#checks[@]} -eq 0 ] && checks=(js jslint python pylint lint)
for check in "${checks[@]}"; do
  case "$check" in
    js) run_js ;;
    js-closing) run_js_closing ;;
    jslint) run_jslint ;;
    python) run_python ;;
    pylint) run_pylint ;;
    lint) run_lint ;;
    rust) run_rust ;;
    e2e) run_e2e ;;
    desktop) run_desktop ;;
    chrome) run_chrome ;;
    chrome-e2e) run_chrome_e2e ;;
    *)
      echo "Unknown check: $check (expected js, js-closing, jslint, python, pylint, lint, rust, e2e, desktop, chrome or chrome-e2e)" >&2
      exit 2
      ;;
  esac
done
