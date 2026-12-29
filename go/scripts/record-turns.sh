#!/bin/sh
# Records whole turns on LobeHub's own agent runtime, for the parity test of
# internal/parity/replay: what replay-turn needs to run them again, the requests that
# were sent and the rows that were left. The models and tools are made up.
# Needs the dependencies of LobeHub, and a Redis that may be written to in
# REDIS_URL.
#   scripts/record-turns.sh <output directory> [seed] [random conversations] [only]
# With 0 conversations it runs the list of scenarios for every protocol.
set -eu
cd "$(dirname "$0")/.."
out=$1
seed=${2:-1}
count=${3:-0}
: "${REDIS_URL:?a Redis for the runtime}"
mkdir -p "$out/blobs"
export TZ=UTC BLOBS="$out/blobs"
# Waiting takes no time here, so the limits on a silent or slow provider would
# stop calls that answer.
export MODEL_FIRST_CHUNK_TIMEOUT=0 MODEL_STREAM_IDLE_TIMEOUT=0 MODEL_SLOW_RESPONSE_TIMEOUT=0
export KEY_VAULTS_SECRET=eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHg=
../node_modules/.bin/tsx --tsconfig ../tsconfig.json scripts/record-turns.cts "$seed" "$count" ${4:+"$4"} > "$out/$seed-$count.turns.jsonl"
