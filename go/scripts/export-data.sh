#!/bin/sh
# Writes the data of the TypeScript engine that is built into the Go one: the
# model catalog, the texts of the context, and the tables of errors and rules.
# Run it after changing one of them. Needs the dependencies of LobeHub.
#   scripts/export-data.sh
set -eu
cd "$(dirname "$0")/.."
export TZ=UTC LC_ALL=en_US.UTF-8
tsx() { ../node_modules/.bin/tsx --tsconfig ../tsconfig.json "$@"; }
# In a file of its own first: a failure must not leave an empty one.
save() { "$@" > "$out.tmp"; mv "$out.tmp" "$out"; }
out=pkg/modelbank/catalog.json save tsx scripts/export-model-catalog.mts
out=pkg/modelruntime/bedrock_hour.txt save tsx scripts/export-bedrock-hour.mts
out=pkg/modelruntime/error_patterns.json save tsx scripts/export-error-patterns.mts
out=pkg/contextengine/texts.json save tsx scripts/export-context-texts.mts
tsx scripts/rules/export.cts pkg/agentruntime
