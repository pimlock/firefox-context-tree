#!/usr/bin/env bash
# Run Context Tree's checks. With no arguments, runs every check in order.
#   scripts/test.sh            # js, jslint, python, pylint, lint
#   scripts/test.sh js python  # only the named checks
#   scripts/test.sh go         # opt-in: Go bridge unit tests, then the bridge contract against the built binary
#   scripts/test.sh rust       # opt-in: Rust bridge fmt, clippy and unit tests, then the bridge contract against the release binary
#   scripts/test.sh e2e        # opt-in: drives the extension in a real Firefox (not run by default)
#   scripts/test.sh desktop    # opt-in: drives the whole Firefox window in a Linux container (needs Docker)
# CI calls the same subcommands, so local and CI runs stay identical.
set -euo pipefail
cd "$(dirname "$0")/.."

# Pinned so lint results do not change underneath us. Bump deliberately.
WEB_EXT_VERSION="${WEB_EXT_VERSION:-10.8.0}"
BIOME_VERSION="${BIOME_VERSION:-2.6.10}"

run_js() {
  echo "==> JavaScript tests (node --test)"
  node --test tests/*.js
}

run_jslint() {
  echo "==> JavaScript lint and format (biome ${BIOME_VERSION})"
  npx --yes "@biomejs/biome@${BIOME_VERSION}" check --error-on-warnings || {
    echo "To apply formatting and safe fixes: npx @biomejs/biome@${BIOME_VERSION} check --write" >&2
    return 1
  }
}

run_python() {
  echo "==> Python tests (unittest)"
  PYTHONPATH=bridge uv run --locked python -m unittest discover -s tests
}

run_pylint() {
  echo "==> Python lint, format and types (ruff, mypy)"
  uv run --locked ruff check
  uv run --locked ruff format --check
  uv run --locked mypy
}

run_lint() {
  echo "==> web-ext lint (web-ext ${WEB_EXT_VERSION})"
  # --self-hosted: the add-on ships its own update_url (GitHub Pages), which AMO-hosted add-ons may not.
  npx --yes "web-ext@${WEB_EXT_VERSION}" lint --self-hosted --source-dir extension
}

run_go() {
  echo "==> Go bridge (go vet, go test, contract tests against the binary)"
  (cd native && go vet ./... && go test ./... && CGO_ENABLED=0 go build -trimpath -o dist/context-tree .)
  CONTEXT_TREE_BRIDGE_CMD=native/dist/context-tree uv run --locked python -m unittest tests.test_bridge_contract
}

run_rust() {
  echo "==> Rust bridge (cargo fmt, clippy, test, contract tests against the release binary)"
  (cd native-rs && cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings \
    && cargo clippy --all-targets --locked --no-default-features -- -D warnings \
    && cargo test --locked && cargo build --release --locked)
  CONTEXT_TREE_BRIDGE_CMD=native-rs/target/release/context-tree uv run --locked python -m unittest tests.test_bridge_contract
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
    go) run_go ;;
    rust) run_rust ;;
    e2e) run_e2e ;;
    desktop) run_desktop ;;
    *) echo "Unknown check: $check (expected js, jslint, python, pylint, lint, go, rust, e2e or desktop)" >&2; exit 2 ;;
  esac
done
