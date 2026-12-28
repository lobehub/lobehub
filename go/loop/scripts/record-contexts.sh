#!/bin/sh
# Records the model messages LobeHub's own context engine builds for random
# conversations, for the tests of loop/contextengine. Needs the dependencies of
# LobeHub.
#   loop/scripts/record-contexts.sh [seed] [conversations] [output file]
set -eu
cd "$(dirname "$0")/../.."
testdata=loop/contextengine/testdata
# The servers run in UTC.
export TZ=UTC
tsx() { ../node_modules/.bin/tsx --tsconfig ../tsconfig.json "$@"; }
if [ "$#" -lt 3 ]; then
  mkdir -p "$testdata"
  tsx loop/scripts/export-context-texts.mts > loop/contextengine/texts.json
fi
out=${3:-$testdata/contexts.jsonl.gz}
# Not in one pipe, which would hide a failure.
tsx loop/scripts/record-contexts.mts "${1:-601}" "${2:-100}" > "$out.tmp"
# Some whose size is where trimming starts, which is rare otherwise, some that
# go on with their messages in memory, and some that lose documents they use.
if [ "$#" -lt 3 ]; then
  tsx loop/scripts/record-contexts.mts "${1:-601}" 12 edge >> "$out.tmp"
  tsx loop/scripts/record-contexts.mts "${1:-601}" 20 memory >> "$out.tmp"
  tsx loop/scripts/record-contexts.mts "${1:-601}" 8 memory long >> "$out.tmp"
  tsx loop/scripts/record-contexts.mts "${1:-601}" 24 documents >> "$out.tmp"
fi
gzip -9n < "$out.tmp" > "$out"
rm "$out.tmp"
