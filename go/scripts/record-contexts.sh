#!/bin/sh
# Records the model messages LobeHub's own context engine builds for random
# conversations, for the tests of pkg/contextengine. Needs the dependencies of
# LobeHub.
#   scripts/record-contexts.sh [seed] [conversations] [output file]
set -eu
cd "$(dirname "$0")/.."
testdata=pkg/contextengine/testdata
# The servers run in UTC.
export TZ=UTC
tsx() { ../node_modules/.bin/tsx --tsconfig ../tsconfig.json "$@"; }
if [ "$#" -lt 3 ]; then
  mkdir -p "$testdata"
  tsx scripts/export-context-texts.mts > pkg/contextengine/texts.json
fi
out=${3:-$testdata/contexts.jsonl.gz}
# Not in one pipe, which would hide a failure.
tsx scripts/record-contexts.mts "${1:-601}" "${2:-100}" > "$out.tmp"
# Some whose size is where trimming starts, which is rare otherwise, some that
# go on with their messages in memory, and some that lose documents they use or
# libraries, and some that take pictures of the screen.
if [ "$#" -lt 3 ]; then
  tsx scripts/record-contexts.mts "${1:-601}" 12 edge >> "$out.tmp"
  tsx scripts/record-contexts.mts "${1:-601}" 20 memory >> "$out.tmp"
  tsx scripts/record-contexts.mts "${1:-601}" 8 memory long >> "$out.tmp"
  tsx scripts/record-contexts.mts "${1:-601}" 24 documents >> "$out.tmp"
  tsx scripts/record-contexts.mts "${1:-601}" 40 libraries >> "$out.tmp"
  tsx scripts/record-contexts.mts "${1:-601}" 30 captures >> "$out.tmp"
fi
gzip -9n < "$out.tmp" > "$out"
rm "$out.tmp"
