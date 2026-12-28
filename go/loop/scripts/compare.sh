#!/bin/sh
# Compares the Go engine with the TypeScript one of this checkout: records again
# what the TypeScript one sends and decides, then runs the Go tests on it. Fails
# when they differ, or when data that is built into the Go services is out of
# date. Needs the dependencies of LobeHub, a Redis in REDIS_URL and a PostgreSQL
# in GO_TEST_DATABASE_URL, both of which it writes to.
#   loop/scripts/compare.sh <directory for recorded turns>
set -eu
turns=$(mkdir -p "$1" && cd "$1" && pwd)
cd "$(dirname "$0")/../.."
: "${REDIS_URL:?a Redis for the runtime}" "${GO_TEST_DATABASE_URL:?a PostgreSQL for the tests}"
loop/scripts/export-data.sh
loop/scripts/record-parity.sh
loop/scripts/record-contexts.sh
loop/scripts/record-rules.sh
loop/scripts/record-turns.sh "$turns"
result=0
AGENT_RUNTIME_TURNS_DIR=$turns go test -tags nodynamic -count=1 ./loop/contextengine ./loop/offline ./loop/provider ./loop/replay ./loop/rules ./loop/upstream || result=$?
outdated=$(git diff --name-only --relative -- loop ':(exclude)loop/*/testdata/*')
if [ -n "$outdated" ]; then
  echo "Commit these, which are built into the Go services:" >&2
  echo "$outdated" >&2
  result=1
fi
exit "$result"
