#!/usr/bin/env bash
# Package the Alfred workflow as dist/Firefox-Contexts.alfredworkflow.
#   scripts/alfred.sh          # build only
#   scripts/alfred.sh --open   # build, then open it so Alfred offers to import it
set -euo pipefail
cd "$(dirname "$0")/.."

# plutil is macOS only; the release job builds the package on Linux, where tests/test_alfred.py already checked it.
if command -v plutil >/dev/null; then plutil -lint -s alfred/info.plist; fi
mkdir -p dist
output="dist/Firefox-Contexts.alfredworkflow"
rm -f "$output"
# An .alfredworkflow file is a zip archive with info.plist at its root.
(cd alfred && zip -q -X "../$output" info.plist context-tree.sh)
echo "Built $output"
[ "${1:-}" = "--open" ] && open "$output"
exit 0
