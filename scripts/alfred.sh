#!/usr/bin/env bash
# Package the Alfred workflow as dist/Firefox-Contexts.alfredworkflow.
#   scripts/alfred.sh          # build only
#   scripts/alfred.sh --open   # build, then open it so Alfred offers to import it
set -euo pipefail
cd "$(dirname "$0")/.."

plutil -lint -s alfred/info.plist
mkdir -p dist
output="dist/Firefox-Contexts.alfredworkflow"
rm -f "$output"
# An .alfredworkflow file is a zip archive with info.plist at its root.
(cd alfred && zip -q -X "../$output" info.plist contexts.py)
echo "Built $output"
[ "${1:-}" = "--open" ] && open "$output"
exit 0
