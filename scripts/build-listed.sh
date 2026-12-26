#!/usr/bin/env bash
# Build Context Tree for its listing on addons.mozilla.org: the same files as a release, without update_url, which AMO
# refuses in add-ons that it updates itself. Uploads nothing, needs no credentials, and leaves the checkout as it is.
#   scripts/build-listed.sh vX.Y.Z    # dist/context_tree-X.Y.Z-listed.zip, to upload in the Developer Hub
#   scripts/build-listed.sh --check   # only check such a build (scripts/test.sh lint)
set -euo pipefail
cd "$(dirname "$0")/.."

tag="${1:?Usage: scripts/build-listed.sh vX.Y.Z | --check}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

git ls-files -z extension | tar --null -T - -cf - | tar -xf - -C "$work"
if [ "$tag" = --check ]; then
  node scripts/release.js listed-manifest >"$work/extension/manifest.json"
else
  # AMO takes a version number once, over listed and unlisted versions together, so this is not the checked-out release's.
  version="$(node scripts/release.js tag-version "$tag")"
  if ! git diff --quiet HEAD -- extension; then
    echo "extension/ has uncommitted changes, which would go into the package. Commit or restore them first." >&2
    exit 1
  fi
  node scripts/release.js listed-manifest "$tag" >"$work/extension/manifest.json"
fi

# Without --self-hosted, these are AMO's rules for listed add-ons. The one warning let through is about Firefox for
# Android, which Context Tree does not support.
lint="$(web-ext lint --output json --source-dir "$work/extension" || true)"
node -e '
  const {errors, warnings} = JSON.parse(process.argv[1]);
  const found = [...errors, ...warnings].filter(({code}) => code !== "KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION");
  for (const {code, file, line, message} of found) console.error(`${code} ${file ?? ""}:${line ?? ""} ${message}`);
  process.exit(found.length ? 1 : 0);
' "$lint"
[ "$tag" != --check ] || exit 0

package="context_tree-$version-listed.zip"
web-ext build --source-dir "$work/extension" --artifacts-dir dist --filename "$package" --overwrite-dest >/dev/null
echo "dist/$package"
