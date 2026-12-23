#!/usr/bin/env bash
# Runs the Chrome scenarios in Chromium inside a Linux container (Docker; on macOS, colima).
#   tests/chrome/run.sh                         # every scenario in tests/chrome/scenarios
#   tests/chrome/run.sh tests/chrome/scenarios/sidebar-tree.mjs
# Screenshots and report.json files go to tests/chrome/artifacts/<scenario>/.
set -euo pipefail
cd "$(dirname "$0")/../.."
IMAGE=context-tree-chrome:spike
if ! log=$(docker build -q -f tests/chrome/image/Dockerfile -t "$IMAGE" . 2>&1); then
  echo "$log" >&2
  echo "Building the $IMAGE image failed." >&2
  exit 1
fi
if [ $# -eq 0 ]; then set -- tests/chrome/scenarios/*.mjs; fi
mkdir -p tests/chrome/artifacts
# The container's user may have another UID than this checkout's owner, as on CI runners.
chmod a+rwx tests/chrome/artifacts
docker run --rm --init --shm-size=1g \
  -v "$PWD:/repo:ro" -v "$PWD/tests/chrome/artifacts:/out" -v context-tree-chrome-npm:/home/agent/.npm \
  "$IMAGE" bash -c '
    set -euo pipefail
    mkdir -p /work/tests/e2e && cp -r /repo/extension /repo/chrome /work/ && cp -r /repo/tests/chrome /work/tests/
    cp -r /repo/tests/e2e/scenarios /repo/tests/e2e/palette.mjs /work/tests/e2e/
    rm -rf /work/tests/chrome/artifacts
    (cd /work/tests/chrome && npm ci --no-audit --no-fund --loglevel=error)
    Xvfb :0 -screen 0 1280x900x24 -nolisten tcp >/dev/null 2>&1 &
    export DISPLAY=:0
    until xdpyinfo >/dev/null 2>&1 || [ -e /tmp/.X11-unix/X0 ]; do sleep 0.1; done
    openbox >/dev/null 2>&1 &
    cd /work && node tests/chrome/drive.mjs --out /out "$@"
  ' run "$@"
