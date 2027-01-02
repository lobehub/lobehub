#!/bin/sh
# Records what the decision rules of the TypeScript runtime answer, as the
# reference for pkg/agentruntime. Needs the dependencies of LobeHub.
#   scripts/record-rules.sh [seed] [rounds] [output directory]
set -eu
cd "$(dirname "$0")/.."
seed=${1:-1}
rounds=${2:-20}
out=${3:-pkg/agentruntime/testdata}
mkdir -p "$out"
export TZ=UTC LC_ALL=en_US.UTF-8
for area in ${RULE_AREAS:-$(cd scripts/rules && ls record-*.cts | sed 's/record-//; s/\.cts//')}; do
  ../node_modules/.bin/tsx --tsconfig ../tsconfig.json "scripts/rules/record-$area.cts" "$seed" "$rounds" > "$out/$area.jsonl.gz"
done
