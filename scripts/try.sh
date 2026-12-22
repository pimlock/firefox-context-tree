#!/usr/bin/env bash
# Open Firefox with a checkout's extension installed, in a profile of its own. The profile keeps its tabs, contexts
# and settings between runs, and every checkout shares it. Your everyday Firefox can stay open and is not touched.
#   scripts/try.sh                     # this checkout
#   scripts/try.sh ../other-worktree   # another checkout
#   scripts/try.sh --reset [CHECKOUT]  # start over with an empty profile
# After changing code, quit this Firefox and run it again. FIREFOX_BIN picks another Firefox (Developer Edition or
# Nightly, as release Firefox refuses unsigned add-ons); CT_TRY_DIR picks another place for the profile. Arguments
# after -- go to Firefox.
set -euo pipefail
unset CDPATH

fail() {
  echo "$1" >&2
  exit 1
}

reset=false
if [ "${1:-}" = "--reset" ]; then
  reset=true
  shift
fi
checkout="$(dirname "$0")/.."
if [ $# -gt 0 ] && [ "$1" != "--" ]; then
  checkout="$1"
  shift
fi
if [ "${1:-}" = "--" ]; then shift; fi
[ -f "$checkout/extension/manifest.json" ] || fail "No extension/manifest.json in $checkout"
checkout="$(cd "$checkout" && pwd)"

firefox="${FIREFOX_BIN:-}"
for candidate in \
  "/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox" \
  "/Applications/Firefox Nightly.app/Contents/MacOS/firefox" \
  "$(command -v firefox-developer-edition || true)" \
  "$(command -v firefox-nightly || true)"; do
  if [ -z "$firefox" ] && [ -x "$candidate" ]; then firefox="$candidate"; fi
done
[ -n "$firefox" ] || fail "No Firefox Developer Edition or Nightly found. Set FIREFOX_BIN."

dir="${CT_TRY_DIR:-$HOME/.local/share/context-tree-try}"
mkdir -p "$dir"
# One spelling of the path, so that the check below finds a running Firefox however CT_TRY_DIR was written.
dir="$(cd "$dir" && pwd -P)"
profile="$dir/profile"
# pgrep takes a regular expression.
pattern="$(printf '%s' "$profile" | sed 's/[][\.*^$+?(){}|]/\\&/g')"
if pgrep -f -- "--profile $pattern" >/dev/null; then
  fail "This profile is already open. Quit that Firefox first, then run this again."
fi
if [ "$reset" = true ] && [ -e "$profile" ]; then
  grep -qs "Written by scripts/try.sh" "$profile/user.js" || fail "Not deleting $profile: this script did not make it."
  rm -rf "$profile"
fi

pages=()
if [ ! -d "$profile" ]; then
  pages=(https://example.com https://developer.mozilla.org https://en.wikipedia.org)
fi
mkdir -p "$profile/extensions"
# The host only uses a socket in a private folder.
chmod 700 "$dir"
cat >"$profile/user.js" <<'PREFS'
// Written by scripts/try.sh on every start.
// Developer Edition and Nightly can run the unsigned add-on in the profile's extensions folder.
user_pref("xpinstall.signatures.required", false);
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.startupScanScopes", 15);
// Otherwise Firefox replaces the checkout's version 0.0.0 with the published release.
user_pref("extensions.update.enabled", false);
user_pref("extensions.update.autoUpdateDefault", false);
// Reopen the last windows and tabs, also when Ctrl+C stopped Firefox.
user_pref("browser.startup.page", 3);
user_pref("browser.sessionstore.max_resumed_crashes", -1);
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
PREFS
package="$profile/extensions/context-tree@pimlock.github.io.xpi"
rm -f "$package"
(cd "$checkout/extension" && zip -q -r -X "$package" . -x '.*' '*/.*')

echo "Extension: $checkout ($(git -C "$checkout" log -1 --format='%h %s' 2>/dev/null || echo "not a git checkout"))"
echo "Profile:   $profile"
# The context-tree host serves one Firefox at a time, and everyday Firefox uses its default socket.
export CONTEXT_TREE_SOCKET="$dir/api.sock"
exec "$firefox" --new-instance --profile "$profile" "$@" ${pages[@]+"${pages[@]}"}
