#!/usr/bin/env bash
# Prepares the checkout in the current folder for the harness: npm packages, the context-tree binary and a sound device.
# The volume /cache keeps packages and binaries for all checkouts, each under a hash of what it was made from.
set -euo pipefail
exec 9>/cache/prepare.lock

packages=/cache/packages/$(sha256sum tests/e2e/package-lock.json | cut -c1-16)
binary=/cache/binaries/$({
  rustc --version
  find native-rs api .agents/skills/manage-context-tree -type f -print0 | sort -z | xargs -0 sha256sum
} | sha256sum | cut -c1-16)

if [ ! -d "$packages" ]; then
  flock 9
  if [ ! -d "$packages" ]; then
    rm -rf "$packages.new" && mkdir -p "$packages.new"
    cp tests/e2e/package.json tests/e2e/package-lock.json "$packages.new"
    npm --prefix "$packages.new" ci --no-audit --no-fund --loglevel=error >&2
    mv "$packages.new" "$packages"
  fi
  flock -u 9
fi
ln -s "$packages/node_modules" tests/e2e/node_modules

if [ ! -x "$binary/context-tree" ]; then
  flock 9
  if [ ! -x "$binary/context-tree" ]; then
    echo "Building the native host…" >&2
    # All checkouts build in one target folder at the same path, and cargo compares only times. So these files have to
    # be newer than the last build.
    find native-rs api .agents/skills/manage-context-tree -type f -exec touch {} +
    (cd native-rs && cargo build --release --locked --quiet) >&2
    mkdir -p "$binary"
    cp "$CARGO_TARGET_DIR/release/context-tree" "$binary/new"
    mv "$binary/new" "$binary/context-tree"
  fi
  flock -u 9
fi
mkdir -p native-rs/target/release
cp "$binary/context-tree" native-rs/target/release/context-tree

# Firefox reports a tab as playing only when it has a device to play on.
pulseaudio -n --daemonize --exit-idle-time=-1 --log-target=null --load=module-null-sink \
  --load="module-native-protocol-unix socket=/tmp/pulse.sock auth-anonymous=1"
