import { p256 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, randomBytes } from '@noble/hashes/utils.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

import { encoder, frame } from './frame';
import { ENCRYPTION_KEY_LENGTH } from './protocol';

const SEAL_LABEL = 'lobehub/device-key/seal/v1';
const POINT_LENGTH = 65;
const CIPHERTEXT_LENGTH = 1088;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;
const NONCE_LENGTH = 12;

const SALT_LENGTH = 32;

/** What agreeing on a secret gives for P-256: the hash of it, as the chips return it. */
export const hashOfShared = (secretKey: Uint8Array, peer: Uint8Array): Uint8Array =>
  // Without the byte in front that compresses the point.
  sha256(p256.getSharedSecret(secretKey, peer).slice(1));

// Web Crypto, which browsers have as well: a page seals for an app.
const aes = async (
  operation: 'decrypt' | 'encrypt',
  secret: Uint8Array,
  info: Uint8Array,
  input: Uint8Array,
) => {
  const okm = hkdf(sha256, secret, undefined, info, KEY_LENGTH + NONCE_LENGTH);
  const { subtle } = globalThis.crypto;
  const key = await subtle.importKey('raw', okm.slice(0, KEY_LENGTH), 'AES-GCM', false, [
    operation,
  ]);
  const parameters = { iv: okm.slice(KEY_LENGTH), name: 'AES-GCM', tagLength: TAG_LENGTH * 8 };
  okm.fill(0);
  return new Uint8Array(await subtle[operation](parameters, key, input.slice()));
};

/** AES-256-GCM with a key and a nonce made from a secret that is used only once. */
const cipherOf = (secret: Uint8Array, info: Uint8Array) => ({
  /** The ciphertext ends with its tag. */
  decrypt: (box: Uint8Array) => aes('decrypt', secret, info, box),
  encrypt: (text: Uint8Array) => aes('encrypt', secret, info, text),
});

const ephemeral = (peer: Uint8Array) => {
  const secret = p256.utils.randomSecretKey();
  const shared = hashOfShared(secret, peer);
  const point = p256.getPublicKey(secret, false);
  secret.fill(0);
  return { point, shared };
};

/**
 * Encrypt for a device. Both halves of its key are needed to open it: P-256, which chips hold, and
 * ML-KEM-768, which a quantum computer is not expected to break. `info` says what it is for; it
 * only opens with the same one.
 *
 * The result is the ephemeral point, the ML-KEM ciphertext, and the AES-256-GCM ciphertext with its tag.
 */
export const seal = async (
  encryptionKey: Uint8Array,
  info: Uint8Array,
  text: Uint8Array,
): Promise<Uint8Array> => {
  if (encryptionKey.length !== ENCRYPTION_KEY_LENGTH) throw new Error('Not an encryption key');
  const { point, shared } = ephemeral(encryptionKey.subarray(0, POINT_LENGTH));
  const kem = ml_kem768.encapsulate(encryptionKey.subarray(POINT_LENGTH));
  const cipher = cipherOf(
    frame(shared, kem.sharedSecret),
    frame(encoder.encode(SEAL_LABEL), encryptionKey, point, kem.cipherText, info),
  );
  return concatBytes(point, kem.cipherText, await cipher.encrypt(text));
};

/** The reverse of `seal`, with the two halves of the device's key. Throws if anything differs. */
export const unseal = async (
  device: {
    agree: (point: Uint8Array) => Promise<Uint8Array>;
    decapsulate: (ciphertext: Uint8Array) => Promise<Uint8Array>;
    encryptionKey: Uint8Array;
  },
  info: Uint8Array,
  sealed: Uint8Array,
): Promise<Uint8Array> => {
  const box = POINT_LENGTH + CIPHERTEXT_LENGTH;
  if (sealed.length < box + TAG_LENGTH) throw new Error('Too short to be sealed');
  const point = sealed.subarray(0, POINT_LENGTH);
  const ciphertext = sealed.subarray(POINT_LENGTH, box);
  const shared = await device.agree(point);
  const secret = await device.decapsulate(ciphertext);
  return cipherOf(
    frame(shared, secret),
    frame(encoder.encode(SEAL_LABEL), device.encryptionKey, point, ciphertext, info),
  ).decrypt(sealed.subarray(box));
};

/** Encrypt for a P-256 key alone, for what stays on this computer. */
export const sealLocally = async (
  own: Uint8Array,
  label: string,
  text: Uint8Array,
): Promise<Uint8Array> => {
  const { point, shared } = ephemeral(own);
  const cipher = cipherOf(shared, frame(encoder.encode(label), own, point));
  return concatBytes(point, await cipher.encrypt(text));
};

export const unsealLocally = async (
  agree: (point: Uint8Array) => Promise<Uint8Array>,
  own: Uint8Array,
  label: string,
  sealed: Uint8Array,
): Promise<Uint8Array> => {
  const point = sealed.subarray(0, POINT_LENGTH);
  return cipherOf(await agree(point), frame(encoder.encode(label), own, point)).decrypt(
    sealed.subarray(POINT_LENGTH),
  );
};

/**
 * Encrypt with a secret of at least 120 random bits. Nobody without the secret can make something
 * that opens, unlike with `seal`. The salt in front keeps two results from sharing a key and a nonce.
 */
export const sealWithSecret = async (
  secret: Uint8Array,
  info: Uint8Array,
  text: Uint8Array,
): Promise<Uint8Array> => {
  const salt = randomBytes(SALT_LENGTH);
  return concatBytes(salt, await cipherOf(frame(salt, secret), info).encrypt(text));
};

export const unsealWithSecret = (
  secret: Uint8Array,
  info: Uint8Array,
  sealed: Uint8Array,
): Promise<Uint8Array> =>
  cipherOf(frame(sealed.subarray(0, SALT_LENGTH), secret), info).decrypt(
    sealed.subarray(SALT_LENGTH),
  );
