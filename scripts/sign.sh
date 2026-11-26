#!/usr/bin/env bash
# Sign Context Tree through addons.mozilla.org as an unlisted (self-distributed) add-on.
# Requires AMO API credentials: https://addons.mozilla.org/developers/addon/api/key/
#   WEB_EXT_API_KEY=user:... WEB_EXT_API_SECRET=... scripts/sign.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${WEB_EXT_API_KEY:?Set WEB_EXT_API_KEY (AMO JWT issuer)}"
: "${WEB_EXT_API_SECRET:?Set WEB_EXT_API_SECRET (AMO JWT secret)}"
npx --yes web-ext@8 lint --source-dir extension --warnings-as-errors=false
npx --yes web-ext@8 sign \
  --source-dir extension \
  --artifacts-dir dist \
  --channel unlisted \
  --approval-timeout 900000
ls -1t dist/*.xpi | head -1
