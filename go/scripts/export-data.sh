#!/bin/sh
# Writes the data of the TypeScript engine that is built into the Go one: the
# model catalog, the texts of the context, and the tables of errors and rules.
# Run it after changing one of them. Needs the dependencies of LobeHub.
#   loop/scripts/export-data.sh
set -eu
cd "$(dirname "$0")/../.."
export TZ=UTC LC_ALL=en_US.UTF-8
tsx() { ../node_modules/.bin/tsx --tsconfig ../tsconfig.json "$@"; }
# In a file of its own first: a failure must not leave an empty one.
save() { "$@" > "$out.tmp"; mv "$out.tmp" "$out"; }
out=loop/provider/catalog.json save tsx loop/scripts/export-model-catalog.mts
out=loop/provider/error_patterns.json save tsx loop/scripts/export-error-patterns.mts
out=loop/contextengine/texts.json save tsx loop/scripts/export-context-texts.mts
tsx loop/scripts/rules/export.cts loop/rules
