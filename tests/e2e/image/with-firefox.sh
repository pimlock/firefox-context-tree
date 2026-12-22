#!/usr/bin/env bash
# with-firefox.sh SLOTS one|all COMMAND...
# Runs COMMAND with one of the SLOTS places for a Firefox, or with all of them, once they are free. The places are locks
# in the volume all runs share, so they also hold between checkouts, and a container that goes away frees its place.
set -euo pipefail
slots=$1
want=$2
shift 2

waiting() { echo "Waiting: other runs have the $slots places for a Firefox in the VM…" >&2; }

if [ "$want" = all ]; then
  for ((i = 1; i <= slots; i++)); do
    exec {fd}>"/cache/firefox/$i"
    flock --nonblock "$fd" || { waiting; flock "$fd"; }
  done
  exec "$@"
fi
for ((round = 0; ; round++)); do
  for ((i = 1; i <= slots; i++)); do
    exec {fd}>"/cache/firefox/$i"
    if flock --nonblock "$fd"; then exec "$@"; fi
    exec {fd}>&-
  done
  [ "$round" -gt 0 ] || waiting
  sleep 1
done
