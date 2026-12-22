#!/usr/bin/env bash
# with-firefox.sh PLACES one|all SECONDS COMMAND...
# Runs COMMAND, for at most SECONDS, with one of the PLACES for a Firefox or with all of them, once they are free. The
# places are locks in the volume all runs share, so they also hold between checkouts, and a container that goes away frees
# its place. Everything COMMAND started has ended before the place is free again.
set -euo pipefail
places=$1
want=$2
seconds=$3
shift 3
locks=${CT_PLACES_DIR:-/cache/firefox}

waiting() { echo "Waiting: other runs have the $places places for a Firefox in the VM…" >&2; }

run() {
  local mark="CT_RUN=$$" code=0 left=1 environment pid
  env "$mark" timeout --kill-after=10 "$seconds" "$@" || code=$?
  # The harness starts Firefox in a process group of its own, which timeout does not reach. All that COMMAND started has
  # the mark in its environment, and another run in this container has a different one.
  while [ "$left" = 1 ]; do
    left=0
    for environment in /proc/[0-9]*/environ; do
      if grep -qzxF -- "$mark" "$environment" 2>/dev/null; then
        pid=${environment//[!0-9]/}
        kill -KILL "$pid" 2>/dev/null || true
        left=1
      fi
    done
    [ "$left" = 0 ] || sleep 0.1
  done
  exit "$code"
}

if [ "$want" = all ]; then
  for ((i = 1; i <= places; i++)); do
    exec {fd}>"$locks/$i"
    flock --nonblock "$fd" || { waiting; flock "$fd"; }
  done
  run "$@"
fi
for ((round = 0; ; round++)); do
  for ((i = 1; i <= places; i++)); do
    exec {fd}>"$locks/$i"
    if flock --nonblock "$fd"; then run "$@"; fi
    exec {fd}>&-
  done
  [ "$round" -gt 0 ] || waiting
  sleep 1
done
