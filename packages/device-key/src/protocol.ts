import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';

const FINGERPRINT_LABEL = 'lobehub/device-key/fingerprint/v1';
const SIGNATURE_LABEL = 'lobehub/device-key/signature/v1';

/** The only algorithm of version 1: ECDSA over P-256 with SHA-256, which both chips support. */
export const DEVICE_KEY_ALGORITHM = 'ES256';

/**
 * What a signature is for when a device registers its key with the account. The payload is the
 * challenge of the server.
 */
export const REGISTER_CONTEXT = 'register';

const encoder = new TextEncoder();

const uint32 = (value: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};

/** Every part carries its length, so two different lists never give the same bytes. */
const frame = (...parts: Uint8Array[]) => {
  const chunks = parts.flatMap((part) => [uint32(part.length), part]);
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

export const toBase64Url = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

export const fromBase64Url = (value: string): Uint8Array => {
  if (!/^[\w-]*$/.test(value)) throw new Error('Not base64url');
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

/** Encode an uncompressed P-256 point (65 bytes), refusing anything that is not on the curve. */
export const encodePublicKey = (point: Uint8Array): string => {
  if (point.length !== 65 || point[0] !== 4) throw new Error('Not an uncompressed P-256 point');
  p256.Point.fromBytes(point).assertValidity();
  return toBase64Url(point);
};

const decodePublicKey = (publicKey: string) => {
  const point = fromBase64Url(publicKey);
  encodePublicKey(point);
  return point;
};

/**
 * The security code people compare: six groups of five digits (about 99 bits) from the hash of
 * the public key. Digits on purpose, so it is never mistaken for the hexadecimal code of the
 * one-time-secret identity, which is another key.
 */
export const securityCode = (publicKey: string): string => {
  const digest = sha256(
    frame(
      encoder.encode(FINGERPRINT_LABEL),
      encoder.encode(DEVICE_KEY_ALGORITHM),
      decodePublicKey(publicKey),
    ),
  );
  return Array.from({ length: 6 }, (_, group) => {
    let value = 0;
    for (const byte of digest.slice(group * 5, group * 5 + 5)) value = value * 256 + byte;
    return String(value % 100_000).padStart(5, '0');
  }).join(' ');
};

/**
 * The 32 bytes a device key signs. `context` names what the signature is for, so one made for a
 * purpose can never be presented for another.
 */
export const signatureDigest = (context: string, payload: Uint8Array): Uint8Array =>
  sha256(
    frame(
      encoder.encode(SIGNATURE_LABEL),
      encoder.encode(DEVICE_KEY_ALGORITHM),
      encoder.encode(context),
      payload,
    ),
  );

/**
 * Check a signature (64 bytes r‖s, base64url). False for anything malformed.
 * `go/pkg/api/devicekey/signature.go` does the same; both are tested with `bothLanguages`.
 */
export const verifySignature = (params: {
  context: string;
  payload: Uint8Array;
  publicKey: string;
  signature: string;
}): boolean => {
  try {
    return p256.verify(
      fromBase64Url(params.signature),
      signatureDigest(params.context, params.payload),
      decodePublicKey(params.publicKey),
      // Chips return either of the two valid `s` values; only this library prefers the low one.
      { format: 'compact', lowS: false, prehash: false },
    );
  } catch {
    return false;
  }
};

/** The Security framework returns DER; signatures travel as r‖s. */
export const derToCompact = (der: Uint8Array): Uint8Array =>
  p256.Signature.fromBytes(der, 'der').toBytes('compact');
