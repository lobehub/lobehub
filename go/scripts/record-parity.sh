#!/bin/sh
# Records what the TypeScript runtime sends for generated calls, for
# internal/parity/request's parity test. Needs the dependencies of LobeHub and
# Node 26.13.1.
#   scripts/record-parity.sh [seed] [calls per api type] [output directory]
# Without an output directory it records the committed calls and replies again.
set -eu
cd "$(dirname "$0")/.."
# How far a broken answer of Bedrock is read depends on the version of Node.
if [ "$(node -v)" != v26.13.1 ]; then
  echo "Record with Node 26.13.1, not $(node -v): the committed answers are from it" >&2
  exit 1
fi
seed=${1:-1}
count=${2:-60}
blobs=internal/parity/request/testdata/blobs
out=${3:-internal/parity/request/testdata}
tsx() { ../node_modules/.bin/tsx --tsconfig ../tsconfig.json "$@"; }
tsx scripts/export-model-catalog.mts > pkg/modelbank/catalog.json
vectors=pkg/modelruntime/testdata
if [ "$#" -ge 3 ]; then vectors=$out; fi
mkdir -p "$vectors"
tsx scripts/export-error-patterns.mts > pkg/modelruntime/error_patterns.json
tsx scripts/record-vectors.mts "$seed" "$((count * 5))" > "$vectors/vectors.jsonl"
if [ "$#" -lt 3 ]; then
  tsx scripts/record-costs.mts "$seed" 1 > "$vectors/costs.jsonl"
  tsx scripts/record-signatures.mts > "$vectors/signatures.jsonl"
  tsx scripts/record-copilot.mts > "$vectors/copilot.jsonl"
  tsx scripts/record-upstream.mts > internal/agentruntime/modelclient/testdata/upstream.jsonl
  # sharp rounds differently on other machines.
  if [ "$(node -p process.arch)" = x64 ]; then
    tsx scripts/record-images.mts > pkg/sharp/testdata/images.jsonl
    tsx scripts/record-pngs.mts > pkg/sharp/testdata/pngs.jsonl
  else
    echo "Kept the recorded images, which need x86-64" >&2
  fi
else
  EVERY_MODEL=1 tsx scripts/record-costs.mts "$seed" 12 > "$vectors/costs.jsonl"
fi
record() {
  if [ "$out" != internal/parity/request/testdata ]; then
    tsx scripts/generate-calls.mts "$1" "$seed" "$count" "$blobs" > "$out/$1.calls.jsonl"
  fi
  tsx scripts/record-requests.mts "$out/$1.calls.jsonl" "$blobs" > "$out/$1.requests.jsonl"
}
# Four at a time.
running=0
for api in ${PARITY_APIS:-cache-duration efforts thinking binding strict resends pages anchoring anthropic bedrock cloudflare azure openai openai-flex azureopenai deepseek moonshot minimax zhipu qwen xai meta volcengine xiaomimimo google vertexai vendors gateways subscriptions opencode others}; do
  record "$api" &
  running=$((running + 1))
  if [ "$running" -eq 4 ]; then wait; running=0; fi
done
wait
# How responses are read.
for api in ${REPLY_SETS:-thoughts refusals chat messages long-steps responses google azure bedrock long-steps-aws cloudflare vendors vendor-google vendor-messages vendor-responses ollama huggingface}; do
  if [ "$out" != internal/parity/request/testdata ]; then
    tsx scripts/generate-replies.mts "$api" "$seed" "$((count * 10))" > "$out/$api.replies.jsonl"
  fi
  tsx scripts/record-replies.mts "$out/$api.replies.jsonl" > "$out/$api.events.jsonl"
done
