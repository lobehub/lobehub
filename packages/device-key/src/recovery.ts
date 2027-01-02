import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from '@noble/hashes/utils.js';

import { encoder, frame } from './frame';
import { fromBase64Url, toBase64Url } from './protocol';

/** What a signature is for when a device keeps the master key for a way to recover it. */
export const MASTER_KEY_RECOVERY_CONTEXT = 'master-key-recovery';

const PASSKEY_LABEL = 'lobehub/master-key/passkey/v1';

/** The ID of the recovery code. An account has one at a time; a passkey has its credential ID. */
export const RECOVERY_CODE_ID = 'code';

/**
 * - `code`: a recovery code, which the person keeps.
 * - `passkey`: a passkey the person signs in with, when it can derive secrets (WebAuthn PRF).
 */
export type RecoveryKind = 'code' | 'passkey';

/** The master key as a way to recover it holds it, once the server hands it out. */
export interface SealedRecovery {
  id: string;
  kind: RecoveryKind;
  masterKeyId: string;
  sealed: string;
}

/** What a device hands to the server for a way to recover the master key. */
export interface MasterKeyRecovery extends SealedRecovery {
  /** The server only returns `sealed` to who has what this is the hash of. */
  authHash: string;
  /** The key of the device that made it. */
  sealedBy: string;
  signature: string;
}

/**
 * Both halves of what recovers the master key. Neither says anything about the other.
 */
export interface RecoverySecret {
  /** For the server, which checks it and then returns the ciphertext. */
  auth: string;
  /** Decrypts that ciphertext, and never leaves the device. */
  secret: Uint8Array;
}

/** What `sealedBy` signs. */
export const masterKeyRecoveryPayload = (
  userId: string,
  { authHash, id, kind, masterKeyId, sealed }: Omit<MasterKeyRecovery, 'sealedBy' | 'signature'>,
): Uint8Array =>
  frame(
    ...[userId, masterKeyId, kind, id, authHash].map((part) => encoder.encode(part)),
    fromBase64Url(sealed),
  );

export const hashOfAuth = (auth: string): string => toBase64Url(sha256(encoder.encode(auth)));

// Crockford's Base32: no I, L, O or U, which are easily misread. Each character has 5 bits.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const HALF_LENGTH = 25;
const GROUP_LENGTH = 5;

/**
 * A new recovery code: two halves of 125 random bits each, in ten groups of five characters. The
 * halves are made independently, so the one the server gets tells nothing about the other.
 */
export const createRecoveryCode = (): string =>
  Array.from(randomBytes(HALF_LENGTH * 2), (byte) => ALPHABET[byte % ALPHABET.length])
    .join('')
    .match(new RegExp(`.{${GROUP_LENGTH}}`, 'g'))!
    .join('-');

/** Nothing when this cannot be a recovery code, such as when a part is missing. */
export const parseRecoveryCode = (code: string): RecoverySecret | undefined => {
  const text = code
    .toUpperCase()
    .replaceAll(/[\s-]/g, '')
    .replaceAll('O', '0')
    .replaceAll(/[IL]/g, '1');
  if (text.length !== HALF_LENGTH * 2 || [...text].some((char) => !ALPHABET.includes(char)))
    return undefined;
  return {
    auth: text.slice(0, HALF_LENGTH),
    secret: encoder.encode(text.slice(HALF_LENGTH)),
  };
};

/** The two halves, from the secret that a passkey derives. That always is the same 32 bytes. */
export const recoverySecretOfPasskey = (derived: Uint8Array): RecoverySecret => {
  const part = (name: string) =>
    hkdf(
      sha256,
      derived,
      undefined,
      frame(encoder.encode(PASSKEY_LABEL), encoder.encode(name)),
      32,
    );
  return { auth: toBase64Url(part('auth')), secret: part('secret') };
};
