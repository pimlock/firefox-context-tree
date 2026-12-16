#!/usr/bin/env bash
# Run Context Tree's checks. With no arguments, runs every check in order.
#   scripts/test.sh            # js, jslint, python, pylint, lint
#   scripts/test.sh js python  # only the named checks
#   scripts/test.sh rust       # opt-in: context-tree fmt, clippy and unit tests, then the contract, MCP and Alfred
#                              # tests against the release binary (python skips those when the binary is not built)
#   scripts/test.sh e2e        # opt-in: drives the extension in a real Firefox (not run by default)
#   scripts/test.sh desktop    # opt-in: drives the whole Firefox window in a Linux container (needs Docker)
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
  echo "==> End-to-end smoke in real Firefox (tests/e2e)"
  [ -d tests/e2e/node_modules ] || npm --prefix tests/e2e ci --silent
  node tests/e2e/drive.mjs run tests/e2e/scenarios/smoke.mjs
}

run_desktop() {
  echo "==> Agent desktop smoke in a Linux container (tests/desktop)"
  node tests/desktop/smoke.mjs
}

checks=("$@")
[ ${#checks[@]} -eq 0 ] && checks=(js jslint python pylint lint)
for check in "${checks[@]}"; do
  case "$check" in
    js) run_js ;;
    jslint) run_jslint ;;
    python) run_python ;;
    pylint) run_pylint ;;
    lint) run_lint ;;
    rust) run_rust ;;
    e2e) run_e2e ;;
    desktop) run_desktop ;;
    *) echo "Unknown check: $check (expected js, jslint, python, pylint, lint, rust, e2e or desktop)" >&2; exit 2 ;;
  esac
done
