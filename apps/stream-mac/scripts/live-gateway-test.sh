#!/bin/bash
# Runs the live gateway test against a Device Gateway checkout started locally with wrangler:
#   scripts/live-gateway-test.sh <path to a device-gateway checkout with node_modules> [command…]
# Generates a throwaway RS256 keypair, starts `wrangler dev --local` with its public key, signs a
# desktop-shaped token for a test user, runs the Swift live tests (or the given command, with
# STREAM_GATEWAY_URL / _TOKEN / _USER set, and _KEY / _SERVICE_TOKEN to sign and revoke a guest's
# grant), then stops wrangler. The guest tests need Screen Recording for the terminal.
set -euo pipefail
CALLER_DIR="$(pwd)"
GATEWAY_DIR="$(cd "${1:?usage: live-gateway-test.sh <device-gateway checkout> [command…]}" && pwd)"
shift
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-8791}"
WORK="$(mktemp -d)"
trap 'kill "$WRANGLER" 2>/dev/null || true; rm -rf "$WORK"' EXIT

cd "$GATEWAY_DIR"
node --input-type=module -e "
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { importJWK, SignJWT } from 'jose';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pub = { ...publicKey.export({ format: 'jwk' }), alg: 'RS256' };
const key = await importJWK({ ...privateKey.export({ format: 'jwk' }), alg: 'RS256' }, 'RS256');
const token = await new SignJWT({ aud: 'urn:lobehub:chat', client_id: 'lobehub-desktop', scope: 'openid profile' })
  .setProtectedHeader({ alg: 'RS256' }).setSubject('live-user').setIssuedAt().setExpirationTime('10m').sign(key);
writeFileSync('$WORK/jwks.json', JSON.stringify({ keys: [pub] }));
writeFileSync('$WORK/token', token);
writeFileSync('$WORK/key', privateKey.export({ format: 'der', type: 'pkcs1' }).toString('base64'));
"
SERVICE_TOKEN="$(uuidgen)"
npx wrangler dev --local --port "$PORT" --var "JWKS_PUBLIC_KEY:$(cat "$WORK/jwks.json")" --var "SERVICE_TOKEN:$SERVICE_TOKEN" > "$WORK/wrangler.log" 2>&1 &
WRANGLER=$!
for _ in $(seq 1 60); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
  sleep 0.5
done

export STREAM_GATEWAY_URL="http://127.0.0.1:$PORT" STREAM_GATEWAY_TOKEN="$(cat "$WORK/token")" STREAM_GATEWAY_USER="live-user"
export STREAM_GATEWAY_KEY="$(cat "$WORK/key")" STREAM_GATEWAY_SERVICE_TOKEN="$SERVICE_TOKEN"
if [ $# -gt 0 ]; then
  cd "$CALLER_DIR"
  "$@"
else
  cd "$ROOT"
  swift test --filter 'twoHelpersNegotiateThroughTheGateway|LiveGuestTests'
fi
