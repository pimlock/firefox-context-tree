#!/usr/bin/env bash
# Sign Context Tree through addons.mozilla.org as an unlisted (self-distributed) add-on.
# Requires AMO API credentials: https://addons.mozilla.org/developers/addon/api/key/
#   node scripts/release.js stamp vX.Y.Z   # main keeps the placeholder version 0.0.0
#   WEB_EXT_API_KEY=user:... WEB_EXT_API_SECRET=... scripts/sign.sh
# Waits up to 15 minutes for approval and downloads the signed .xpi to dist/. Set AMO_APPROVAL_TIMEOUT=0
# (milliseconds) to upload without waiting, then fetch the file later with scripts/amo.js collect.
set -euo pipefail
cd "$(dirname "$0")/.."
# Pin an exact release: npx downloads and runs this package with the AMO secret in its environment.
WEB_EXT_VERSION=8.10.0
APPROVAL_TIMEOUT="${AMO_APPROVAL_TIMEOUT:-900000}"
if ! [[ "$APPROVAL_TIMEOUT" =~ ^[0-9]+$ ]]; then
  echo "AMO_APPROVAL_TIMEOUT must be a number of milliseconds." >&2
  exit 2
fi
: "${WEB_EXT_API_KEY:?Set WEB_EXT_API_KEY (AMO JWT issuer)}"
: "${WEB_EXT_API_SECRET:?Set WEB_EXT_API_SECRET (AMO JWT secret)}"
# main keeps the placeholder version; AMO would accept it once and then never again.
if [ "$(node -p 'require("./extension/manifest.json").version')" = "0.0.0" ]; then
  echo "Set the release version first: node scripts/release.js stamp vX.Y.Z" >&2
  exit 1
fi
env -u WEB_EXT_API_KEY -u WEB_EXT_API_SECRET npx --yes "web-ext@$WEB_EXT_VERSION" lint --source-dir extension --self-hosted --warnings-as-errors=false
npx --yes "web-ext@$WEB_EXT_VERSION" sign \
  --source-dir extension \
  --artifacts-dir dist \
  --channel unlisted \
  --approval-timeout "$APPROVAL_TIMEOUT"
if [ "$APPROVAL_TIMEOUT" != 0 ]; then
  ls -1t dist/*.xpi | head -1
fi
