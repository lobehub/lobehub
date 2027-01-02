import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

const FINGERPRINT_LABEL = 'lobehub/device-key/fingerprint/v1';
const SIGNATURE_LABEL = 'lobehub/device-key/signature/v1';

/**
 * - `ES256`: ECDSA over P-256 with SHA-256, which every chip supports.
 * - `ML-DSA-65`: FIPS 204, which a quantum computer cannot forge as far as anyone knows.
 */
export type DeviceKeyAlgorithm = 'ES256' | 'ML-DSA-65';

const P256_POINT_LENGTH = 65;
const ML_DSA_65_KEY_LENGTH = 1952;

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

/** The length tells which algorithm a public key is for. Throws for anything that is not a key. */
const algorithmOf = (key: Uint8Array): DeviceKeyAlgorithm => {
  if (key.length === P256_POINT_LENGTH && key[0] === 4) {
    p256.Point.fromBytes(key).assertValidity();
    return 'ES256';
  }
  // Every string of this length is a key.
  if (key.length === ML_DSA_65_KEY_LENGTH) return 'ML-DSA-65';
  throw new Error('Neither an uncompressed P-256 point nor an ML-DSA-65 public key');
};

/** Encode an uncompressed P-256 point (65 bytes) or an ML-DSA-65 key (1952 bytes). */
export const encodePublicKey = (key: Uint8Array): string => {
  algorithmOf(key);
  return toBase64Url(key);
};

const decodePublicKey = (publicKey: string) => {
  const key = fromBase64Url(publicKey);
  return { algorithm: algorithmOf(key), key };
};

export const keyAlgorithm = (publicKey: string): DeviceKeyAlgorithm =>
  decodePublicKey(publicKey).algorithm;

/** Whether a quantum computer, too, is expected to be unable to forge the signatures of the key. */
export const isQuantumResistant = (publicKey: string): boolean =>
  keyAlgorithm(publicKey) === 'ML-DSA-65';

/**
 * The security code people compare: six groups of five digits (about 99 bits) from the hash of
 * the public key. Digits on purpose, so it is never mistaken for the hexadecimal code of the
 * one-time-secret identity, which is another key.
 */
export const securityCode = (publicKey: string): string => {
  const { algorithm, key } = decodePublicKey(publicKey);
  const digest = sha256(frame(encoder.encode(FINGERPRINT_LABEL), encoder.encode(algorithm), key));
  return Array.from({ length: 6 }, (_, group) => {
    let value = 0;
    for (const byte of digest.slice(group * 5, group * 5 + 5)) value = value * 256 + byte;
    return String(value % 100_000).padStart(5, '0');
  }).join(' ');
};

/**
 * The 32 bytes a device key signs, as a message without a context for ML-DSA. `context` names what the signature is for, so one made for a
 * purpose can never be presented for another.
 */
export const signatureDigest = (
  algorithm: DeviceKeyAlgorithm,
  context: string,
  payload: Uint8Array,
): Uint8Array =>
  sha256(
    frame(
      encoder.encode(SIGNATURE_LABEL),
      encoder.encode(algorithm),
      encoder.encode(context),
      payload,
    ),
  );

/**
 * Check a signature (r‖s of 64 bytes, or 3309 bytes of ML-DSA-65; base64url). False for anything malformed.
 * `go/pkg/api/devicekey/signature.go` does the same; both are tested with `bothLanguages`.
 */
export const verifySignature = (params: {
  context: string;
  payload: Uint8Array;
  publicKey: string;
  signature: string;
}): boolean => {
  try {
    const { algorithm, key } = decodePublicKey(params.publicKey);
    const signature = fromBase64Url(params.signature);
    const digest = signatureDigest(algorithm, params.context, params.payload);
    if (algorithm === 'ML-DSA-65') return ml_dsa65.verify(signature, digest, key);
    // Chips return either of the two valid `s` values; only this library prefers the low one.
    return p256.verify(signature, digest, key, { format: 'compact', lowS: false, prehash: false });
  } catch {
    return false;
  }
};

/** The Security framework returns DER; signatures travel as r‖s. */
export const derToCompact = (der: Uint8Array): Uint8Array =>
  p256.Signature.fromBytes(der, 'der').toBytes('compact');
