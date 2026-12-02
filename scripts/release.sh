#!/usr/bin/env bash
# Cut a release by tagging main. The tag is the version; main's manifest keeps the placeholder 0.0.0.
# Pushing the tag starts .github/workflows/release.yml, which writes the version into the manifest,
# signs the add-on on AMO, publishes a GitHub Release, and adds the version to updates.json on gh-pages.
#   scripts/release.sh 0.5.0          # tag locally, then print the push command
#   scripts/release.sh 0.5.0 --push   # also push the tag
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
git fetch --quiet --tags origin main
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "Local main differs from origin/main. Pull or push first." >&2
  exit 1
fi
case "$version" in
  auto | patch | minor | major) version="$(node scripts/release.js next-version "$version")" ;;
esac
if git rev-parse --quiet --verify "refs/tags/v$version" >/dev/null; then
  echo "Tag v$version already exists." >&2
  exit 1
fi
node scripts/release.js verify-tag "v$version" >/dev/null
echo "Releasing $version"

git tag -a "v$version" -m "Context Tree $version"
if [ "$push" = "--push" ]; then
  git push origin "refs/tags/v$version"
else
  echo "Tagged v$version. Publish it with: git push origin v$version"
fi
