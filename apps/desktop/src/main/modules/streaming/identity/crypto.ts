import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

import {
  type StreamIdentity,
  type StreamIdentityFields,
  streamIdentityMessage,
  streamPairingInput,
} from '@lobechat/electron-client-ipc/streaming';

// DER prefixes that turn a raw Ed25519 seed / public key into PKCS #8 / SPKI (RFC 8410).
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

const privateKeyOf = (seed: Uint8Array) =>
  createPrivateKey({ format: 'der', key: Buffer.concat([PKCS8_PREFIX, seed]), type: 'pkcs8' });

const publicKeyOf = (raw: Buffer) =>
  createPublicKey({ format: 'der', key: Buffer.concat([SPKI_PREFIX, raw]), type: 'spki' });

/** Signs this end's part of a stream session with the device identity seed. */
export const signStreamIdentity = (
  fields: StreamIdentityFields,
  seed: Uint8Array,
): StreamIdentity => {
  const key = privateKeyOf(seed);
  const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32);
  return {
    publicKey: publicKey.toString('base64url'),
    sig: sign(null, Buffer.from(streamIdentityMessage(fields), 'utf8'), key).toString('base64url'),
    v: 1,
  };
};

/** The bytes of base64url text written the one way an encoder writes them; undefined otherwise. */
const canonicalBytes = (text: string) => {
  const bytes = Buffer.from(text, 'base64url');
  return bytes.toString('base64url') === text ? bytes : undefined;
};

/**
 * Whether `identity` signs `fields` (the peer's view of the session). Never throws. A key or
 * signature written another way than its bytes encode to is refused: keys are compared as text, so
 * a re-encoded key would otherwise pass for another device's.
 */
export const verifyStreamIdentity = (
  fields: StreamIdentityFields,
  identity: StreamIdentity,
): boolean => {
  try {
    const raw = canonicalBytes(identity.publicKey);
    const signature = canonicalBytes(identity.sig);
    if (raw?.length !== 32 || signature?.length !== 64) return false;
    return verify(
      null,
      Buffer.from(streamIdentityMessage(fields), 'utf8'),
      publicKeyOf(raw),
      signature,
    );
  } catch {
    return false;
  }
};

/** The six digits both screens show before a viewer is allowed from now on. */
export const streamPairingCode = (input: Parameters<typeof streamPairingInput>[0]): string => {
  const digest = createHash('sha256').update(streamPairingInput(input), 'utf8').digest();
  const value = ((digest[0] << 16) | (digest[1] << 8) | digest[2]) % 1_000_000;
  return value.toString().padStart(6, '0');
};
