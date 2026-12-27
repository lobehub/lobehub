import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

/**
 * PKCS8 DER prefix for Ed25519 private keys.
 *
 * ASN.1 structure:
 *   SEQUENCE {
 *     INTEGER 0 (version)
 *     SEQUENCE { OID 1.3.101.112 (Ed25519) }
 *     OCTET STRING { OCTET STRING { <32-byte seed> } }
 *   }
 */
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function webhookKey(clientSecret: string) {
  const secret = Buffer.from(clientSecret);
  if (!secret.length) throw new Error('Missing QQ client secret');
  const seed = Buffer.alloc(32, secret);
  return createPrivateKey({
    format: 'der',
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    type: 'pkcs8',
  });
}

export function signWebhookResponse(timestamp: string, content: string, clientSecret: string) {
  return sign(null, Buffer.from(timestamp + content), webhookKey(clientSecret)).toString('hex');
}

export function verifyWebhookRequest(headers: Headers, body: Buffer, clientSecret: string) {
  const timestamp = headers.get('X-Signature-Timestamp');
  const signature = headers.get('X-Signature-Ed25519');
  if (!timestamp || !/^\d+$/.test(timestamp) || !signature || !/^[\da-f]{128}$/i.test(signature))
    return false;

  return verify(
    null,
    Buffer.concat([Buffer.from(timestamp), body]),
    createPublicKey(webhookKey(clientSecret)),
    Buffer.from(signature, 'hex'),
  );
}
