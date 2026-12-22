#!/usr/bin/env bash
# Installs the Firefox Developer Edition build pinned in firefox.sha256 into the directory given (as <dir>/firefox),
# after checking the tarball against the SHA-256 committed there. Used by this Dockerfile, tests/e2e/image and
# .github/workflows/perf.yml.
#   FIREFOX_ARCH    Linux architecture to install (default: uname -m)
#   FIREFOX_MIRROR  where the releases are (default: Mozilla's CDN); the pinned SHA-256 is checked either way
set -euo pipefail

dest="$1"
sums="$(cd "$(dirname "$0")" && pwd)/firefox.sha256"
mirror="${FIREFOX_MIRROR:-https://download-installer.cdn.mozilla.net/pub/devedition/releases}"
arch="${FIREFOX_ARCH:-$(uname -m)}"

if ! line="$(grep -E "^[0-9a-f]{64}  linux-${arch}/en-US/firefox-[0-9a-z.]+\.tar\.xz$" "$sums")"; then
  echo "No pinned Firefox for linux-${arch} in ${sums}" >&2
  exit 1
fi
file="${line#*  }"
version="${file##*/firefox-}"
version="${version%.tar.xz}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
echo "Installing Firefox Developer Edition ${version} (${file})"
curl -fsSL --create-dirs -o "$work/$file" "$mirror/$version/$file"
(cd "$work" && printf '%s\n' "$line" | sha256sum -c -)
mkdir -p "$dest"
tar -xJf "$work/$file" -C "$dest"
