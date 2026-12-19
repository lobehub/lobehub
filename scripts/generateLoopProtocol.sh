#!/bin/sh
# Run from an OSS checkout with pnpm dependencies and protoc installed.
set -eu
cd "$(dirname "$0")/.."
root=apps/server/src/modules/AgentLoop/proto
mkdir -p "$root"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
protoc -I proto --plugin=protoc-gen-es=node_modules/.bin/protoc-gen-es \
  --es_out="$tmp" --es_opt=target=ts proto/lobehub/loop/v1/*.proto
for file in "$tmp"/lobehub/loop/v1/*_pb.ts; do
  sed '/^\/\* eslint-disable \*\/$/d' "$file" > "$root/$(basename "$file")"
done
node_modules/.bin/oxlint --fix "$root"/*_pb.ts
node_modules/.bin/prettier --parser typescript --write "$root"/*_pb.ts
