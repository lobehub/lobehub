#!/bin/sh
# Compares the Go engine with the TypeScript one of this checkout: records again
# what the TypeScript one sends and decides, then runs the Go tests on it. Fails
# when they differ, or when data that is built into the Go services is out of
# date. Needs the dependencies of LobeHub, Node 26.13.1, a Redis in REDIS_URL and
# a PostgreSQL in GO_TEST_DATABASE_URL. It writes to both.
#   scripts/compare.sh <directory for recorded turns>
set -eu
turns=$(mkdir -p "$1" && cd "$1" && pwd)
cd "$(dirname "$0")/.."
: "${REDIS_URL:?a Redis for the runtime}" "${GO_TEST_DATABASE_URL:?a PostgreSQL for the tests}"
scripts/record-parity.sh
scripts/export-data.sh
scripts/record-contexts.sh
scripts/record-rules.sh
scripts/record-turns.sh "$turns"
result=0
AGENT_RUNTIME_TURNS_DIR=$turns go test -tags nodynamic -count=1 ./pkg/contextengine ./internal/parity/request ./pkg/modelruntime ./internal/parity/replay ./pkg/agentruntime ./internal/agentruntime/modelclient || result=$?
outdated=$(git diff --name-only --relative -- internal pkg ':(exclude,glob)**/testdata/**')
if [ -n "$outdated" ]; then
  echo "Commit these, which are built into the Go services:" >&2
  echo "$outdated" >&2
  result=1
fi
exit "$result"
