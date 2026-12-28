#!/bin/sh
# Checks what an image of go/Dockerfile starts: each of its commands starts its
# own service, which without settings ends with an error, and no command starts
# nothing.
#   loop/scripts/check-image.sh <image>
set -eu
image=$1
failed=0
expect() {
  want=$1
  shift
  if output=$(docker run --rm "$image" "$@" 2>&1); then
    echo "'$*' did not fail" >&2
    failed=1
  elif ! printf '%s' "$output" | grep -q "$want"; then
    echo "'$*' failed with something else than '$want': $output" >&2
    failed=1
  else
    echo "'$*': $output"
  fi
}
expect 'worker stopped' /loop-worker
expect 'gateway stopped' /loop-gateway
expect 'watchdog stopped' /loop-watchdog
expect 'no command specified'
exit "$failed"
