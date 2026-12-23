#!/usr/bin/env bash
# Prepares the checkout in the current folder for the Chrome scenarios: what the Firefox harness needs (the context-tree
# binary and a sound device among it), the npm packages of tests/chrome, and a screen with a window manager.
set -euo pipefail
/opt/e2e/prepare.sh

packages=/cache/packages/chrome-$(sha256sum tests/chrome/package-lock.json | cut -c1-16)
if [ ! -d "$packages" ]; then
  exec 9>/cache/prepare.lock
  flock 9
  if [ ! -d "$packages" ]; then
    rm -rf "$packages.new" && mkdir -p "$packages.new"
    cp tests/chrome/package.json tests/chrome/package-lock.json "$packages.new"
    npm --prefix "$packages.new" ci --no-audit --no-fund --loglevel=error >&2
    mv "$packages.new" "$packages"
  fi
  exec 9>&-
fi
ln -s "$packages/node_modules" tests/chrome/node_modules

setsid Xvfb "$DISPLAY" -screen 0 1280x900x24 -nolisten tcp >/dev/null 2>&1 &
for ((i = 0; i < 100; i++)); do
  if xdpyinfo >/dev/null 2>&1; then
    setsid openbox >/dev/null 2>&1 &
    exit 0
  fi
  sleep 0.1
done
echo "Xvfb did not start" >&2
exit 1
