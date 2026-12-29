#!/bin/sh
# Checks what an image of go/Dockerfile starts: each of its commands starts its
# own service, which without settings ends with an error, and no command starts
# nothing. Their lines have the version of package.json.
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
expect 'worker stopped' /worker
expect 'gateway stopped' /gateway
expect 'watchdog stopped' /watchdog
expect 'no command specified'
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$(dirname "$0")/../../../package.json")
for command in /worker /gateway /watchdog; do
  expect "\"version\":\"$version\"" "$command"
done
exit "$failed"
