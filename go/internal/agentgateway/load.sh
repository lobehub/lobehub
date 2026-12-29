#!/bin/sh
# Real sockets, no access to the host's ephemeral port range, network or secrets.
set -eu
mode=${1:-idle}
case "$mode" in
  idle) test_name=TestGatewayIdleScale ;;
  reconnect) test_name=TestGatewayReconnectScale ;;
  *) test_name= ;;
esac
if [ "$#" -gt 1 ] || [ -z "$test_name" ]; then
  echo "Usage: $0 [idle|reconnect]" >&2
  exit 2
fi
cd "$(dirname "$0")/../.."
work=$(mktemp -d /tmp/gateway-load.XXXXXX)
trap 'rm -f "$work/gateway.test"; rmdir "$work"' EXIT
case "$(docker info --format '{{.OSType}}/{{.Architecture}}')" in
  linux/aarch64|linux/arm64) arch=arm64 ;;
  linux/x86_64|linux/amd64) arch=amd64 ;;
  *) echo "A Linux Docker engine on arm64 or amd64 is required" >&2; exit 2 ;;
esac
CGO_ENABLED=0 GOOS=linux GOARCH=$arch go test -c -o "$work/gateway.test" ./internal/agentgateway
docker run --rm --network=none --read-only --tmpfs /tmp:rw,size=256m --memory=4g --cpus=4 \
  --pids-limit=512 --ulimit nofile=65536:65536 --cap-drop ALL --security-opt=no-new-privileges \
  --mount "type=bind,source=$work/gateway.test,target=/gateway.test,readonly" \
  -e GOMAXPROCS=4 -e AGENT_RUNTIME_LOAD_ISOLATED=1 -e AGENT_RUNTIME_GATEWAY_LOAD_MODE="$mode" \
  -e AGENT_RUNTIME_GATEWAY_LOAD="${AGENT_RUNTIME_GATEWAY_LOAD:-10000}" \
  -e AGENT_RUNTIME_GATEWAY_LOAD_CYCLE="${AGENT_RUNTIME_GATEWAY_LOAD_CYCLE:-30s}" \
  --entrypoint /gateway.test "${AGENT_RUNTIME_LOAD_IMAGE:-redis:7-alpine}" \
  -test.timeout=9m -test.v -test.run="^${test_name}$"
