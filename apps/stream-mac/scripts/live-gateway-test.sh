#!/bin/bash
# Runs the live gateway test against a Device Gateway checkout started locally with wrangler:
#   scripts/live-gateway-test.sh <path to a device-gateway checkout with node_modules>
# Generates a throwaway RS256 keypair, starts `wrangler dev --local` with its public key, signs a
# desktop-shaped token for a test user, runs the test, then stops wrangler.
set -euo pipefail
GATEWAY_DIR="$(cd "${1:?usage: live-gateway-test.sh <device-gateway checkout>}" && pwd)"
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
"
npx wrangler dev --local --port "$PORT" --var "JWKS_PUBLIC_KEY:$(cat "$WORK/jwks.json")" > "$WORK/wrangler.log" 2>&1 &
WRANGLER=$!
for _ in $(seq 1 60); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
  sleep 0.5
done

cd "$ROOT"
STREAM_GATEWAY_URL="http://127.0.0.1:$PORT" STREAM_GATEWAY_TOKEN="$(cat "$WORK/token")" STREAM_GATEWAY_USER="live-user" \
  swift test --filter twoHelpersNegotiateThroughTheGateway
