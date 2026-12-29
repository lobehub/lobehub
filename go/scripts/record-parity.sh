#!/bin/sh
# Records what the TypeScript runtime sends for generated calls, for
# loop/offline's parity test. Needs the dependencies of LobeHub.
#   loop/scripts/record-parity.sh [seed] [calls per api type] [output directory]
# Without an output directory it records the committed calls and replies again.
set -eu
cd "$(dirname "$0")/../.."
seed=${1:-1}
count=${2:-60}
blobs=loop/offline/testdata/blobs
out=${3:-loop/offline/testdata}
tsx() { ../node_modules/.bin/tsx --tsconfig ../tsconfig.json "$@"; }
tsx loop/scripts/export-model-catalog.mts > loop/provider/catalog.json
vectors=loop/provider/testdata
if [ "$#" -ge 3 ]; then vectors=$out; fi
mkdir -p "$vectors"
tsx loop/scripts/export-error-patterns.mts > loop/provider/error_patterns.json
tsx loop/scripts/record-vectors.mts "$seed" "$((count * 5))" > "$vectors/vectors.jsonl"
if [ "$#" -lt 3 ]; then
  tsx loop/scripts/record-costs.mts "$seed" 1 > "$vectors/costs.jsonl"
  tsx loop/scripts/record-signatures.mts > "$vectors/signatures.jsonl"
  tsx loop/scripts/record-copilot.mts > "$vectors/copilot.jsonl"
  tsx loop/scripts/record-upstream.mts > loop/upstream/testdata/upstream.jsonl
  # sharp rounds differently on other machines.
  if [ "$(node -p process.arch)" = x64 ]; then
    tsx loop/scripts/record-images.mts > loop/picture/testdata/images.jsonl
    tsx loop/scripts/record-pngs.mts > loop/picture/testdata/pngs.jsonl
  else
    echo "Kept the recorded images, which need x86-64" >&2
  fi
else
  EVERY_MODEL=1 tsx loop/scripts/record-costs.mts "$seed" 12 > "$vectors/costs.jsonl"
fi
record() {
  if [ "$out" != loop/offline/testdata ]; then
    tsx loop/scripts/generate-calls.mts "$1" "$seed" "$count" "$blobs" > "$out/$1.calls.jsonl"
  fi
  tsx loop/scripts/record-requests.mts "$out/$1.calls.jsonl" "$blobs" > "$out/$1.requests.jsonl"
}
# Four at a time.
running=0
for api in ${PARITY_APIS:-efforts thinking binding strict resends pages anchoring anthropic bedrock cloudflare azure openai openai-flex azureopenai deepseek moonshot minimax zhipu qwen xai meta volcengine xiaomimimo google vertexai vendors gateways subscriptions opencode others}; do
  record "$api" &
  running=$((running + 1))
  if [ "$running" -eq 4 ]; then wait; running=0; fi
done
wait
# How responses are read.
for api in ${REPLY_SETS:-thoughts refusals chat messages long-steps responses google azure bedrock long-steps-aws cloudflare vendors vendor-google vendor-messages vendor-responses ollama huggingface}; do
  if [ "$out" != loop/offline/testdata ]; then
    tsx loop/scripts/generate-replies.mts "$api" "$seed" "$((count * 10))" > "$out/$api.replies.jsonl"
  fi
  tsx loop/scripts/record-replies.mts "$out/$api.replies.jsonl" > "$out/$api.events.jsonl"
done
