#!/bin/sh
# Run from an OSS checkout with pnpm dependencies and protoc installed.
set -eu
cd "$(dirname "$0")/.."
root=apps/server/src/modules/AgentLoop/proto
mkdir -p "$root"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
protoc -I proto --plugin=protoc-gen-es=node_modules/.bin/protoc-gen-es \
  --es_out="$tmp" --es_opt=target=ts proto/lobehub/loop/v1/loop.proto
sed '/^\/\* eslint-disable \*\/$/d' "$tmp/lobehub/loop/v1/loop_pb.ts" > "$root/loop_pb.ts"
node_modules/.bin/oxlint --fix "$root/loop_pb.ts"
node_modules/.bin/prettier --parser typescript --write "$root/loop_pb.ts"
