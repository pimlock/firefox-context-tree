#!/bin/sh
# Installs the context-tree command from a GitHub release into ~/.local/bin, without sudo, and registers it
# with Firefox, or with the browser that --browser names.
#   curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh
#   curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh -s v1.4.0   # a specific release (default: the latest)
#   curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh -s -- --browser chrome   # or chromium, for the Chrome build
# Environment: CONTEXT_TREE_BIN_DIR (default ~/.local/bin), CONTEXT_TREE_SKIP_REGISTER=1 to skip `context-tree setup --no-pair`,
# CONTEXT_TREE_RELEASES (default https://github.com/pimlock/firefox-context-tree/releases) to use a mirror.
set -eu

repo_releases="${CONTEXT_TREE_RELEASES:-https://github.com/pimlock/firefox-context-tree/releases}"
bin_dir="${CONTEXT_TREE_BIN_DIR:-$HOME/.local/bin}"
tag=latest
browser=firefox

fail() {
  echo "install.sh: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --browser)
      [ $# -gt 1 ] || fail "--browser needs a browser: firefox, chrome or chromium."
      browser="$2"
      shift
      ;;
    --browser=*) browser="${1#*=}" ;;
    -*) fail "unknown option $1. The options are --browser firefox, chrome or chromium, and a release such as v1.4.0." ;;
    ?*) tag="$1" ;;
  esac
  shift
done
case "$browser" in
  firefox) name=Firefox setup=setup ;;
  chrome) name="Google Chrome" setup="setup --browser chrome" ;;
  chromium) name=Chromium setup="setup --browser chromium" ;;
  *) fail "unknown browser $browser. Use firefox, chrome or chromium." ;;
esac

fetch() {
  if command -v curl >/dev/null; then
    case "$1" in
      https://*) curl -fsSL --proto '=https' --tlsv1.2 -o "$2" "$1" ;;
      *) curl -fsSL -o "$2" "$1" ;;
    esac
  elif command -v wget >/dev/null; then
    wget -q -O "$2" "$1"
  else
    fail "needs curl or wget."
  fi
}

sha256() {
  if command -v sha256sum >/dev/null; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

# Runs only once the whole script has arrived, as a download can stop anywhere.
main() {
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "context-tree supports macOS and Linux, not $(uname -s)." ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=amd64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "no build for $(uname -m)." ;;
  esac

  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT INT TERM

  if [ "$tag" = latest ]; then
    base="$repo_releases/latest/download"
  else
    base="$repo_releases/download/$tag"
  fi
  fetch "$base/checksums.txt" "$work/checksums.txt" || fail "cannot download checksums.txt from $base."
  # Archive names carry the version without the v: context-tree_1.4.0_darwin_arm64.tar.gz
  archive="$(grep -E "  context-tree_[^ ]+_${os}_${arch}\.tar\.gz\$" "$work/checksums.txt" | head -n 1 | awk '{print $2}')"
  [ -n "$archive" ] || fail "the release has no context-tree build for $os/$arch."
  expected="$(grep -E "  ${archive}\$" "$work/checksums.txt" | awk '{print $1}')"
  fetch "$base/$archive" "$work/$archive" || fail "cannot download $archive."
  actual="$(sha256 "$work/$archive")"
  [ "$actual" = "$expected" ] || fail "checksum mismatch for $archive (expected $expected, got $actual)."

  mkdir -p "$work/unpacked"
  tar -xzf "$work/$archive" -C "$work/unpacked"
  [ -f "$work/unpacked/context-tree" ] || fail "$archive does not contain context-tree."
  chmod 755 "$work/unpacked/context-tree"
  if [ "$browser" != firefox ] && ! "$work/unpacked/context-tree" setup --help | grep -q -e --browser; then
    fail "context-tree $tag cannot register with $name: that needs a version newer than 0.27.0. Nothing was installed."
  fi
  mkdir -p "$bin_dir"
  bin="$bin_dir/context-tree"
  # Replace atomically, so a running host keeps its old binary until it restarts.
  cp "$work/unpacked/context-tree" "$bin_dir/.context-tree.new"
  mv -f "$bin_dir/.context-tree.new" "$bin"
  echo "Installed $("$bin" version) to $bin"

  case ":$PATH:" in
    *":$bin_dir:"*) ;;
    *) echo "Add $bin_dir to your PATH to run context-tree from a terminal." ;;
  esac

  if [ "${CONTEXT_TREE_SKIP_REGISTER:-}" = 1 ]; then
    # As setup does: the name if this shell finds the new binary by it, else the full path as one word.
    command="$bin"
    if [ "$(command -v context-tree)" = "$bin" ]; then
      command=context-tree
    else
      case "$bin" in
        *[!A-Za-z0-9/._+@%:,-]*) command="'$(printf '%s' "$bin" | sed "s/'/'\\\\''/g")'" ;;
      esac
    fi
    echo "Run \`$command $setup\` to register it with $name and pair it."
  else
    # $setup is a command with its options.
    # shellcheck disable=SC2086
    "$bin" $setup --no-pair
  fi
}

main
