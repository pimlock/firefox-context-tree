#!/usr/bin/env bash
# Cut a release: bump extension/manifest.json, commit "chore: release X.Y.Z", tag vX.Y.Z.
# Pushing the tag starts .github/workflows/release.yml, which signs the add-on on AMO,
# publishes a GitHub Release, and adds the version to updates.json on gh-pages.
#   scripts/release.sh 0.5.0          # commit and tag locally, then print the push command
#   scripts/release.sh 0.5.0 --push   # also push main and the tag
#   scripts/release.sh auto --push    # pick the version from commits since the last tag
#                                     # (also patch, minor or major)
set -euo pipefail
cd "$(dirname "$0")/.."

version="${1:?Usage: scripts/release.sh X.Y.Z|auto|patch|minor|major [--push]}"
push="${2:-}"
if [ -n "$push" ] && [ "$push" != "--push" ]; then
  echo "Unknown option: $push" >&2
  exit 2
fi

branch="$(git symbolic-ref --short HEAD)"
if [ "$branch" != "main" ]; then
  echo "Release from main (currently on $branch)." >&2
  exit 1
fi
if [ -n "$(git status --porcelain)" ]; then
  echo "Commit or stash local changes first." >&2
  exit 1
fi
git fetch --quiet --tags origin main
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "Local main differs from origin/main. Pull or push first." >&2
  exit 1
fi
case "$version" in
  auto | patch | minor | major) version="$(node scripts/release.js next-version "$version")" ;;
esac
echo "Releasing $version"

scripts/test.sh js
node scripts/release.js bump "$version" >/dev/null
git add extension/manifest.json
git commit --quiet -m "chore: release $version"
git tag -a "v$version" -m "Context Tree $version"
node scripts/release.js verify-tag "v$version" >/dev/null

if [ "$push" = "--push" ]; then
  git push --atomic origin main "v$version"
else
  echo "Tagged v$version. Publish it with: git push --atomic origin main v$version"
fi
