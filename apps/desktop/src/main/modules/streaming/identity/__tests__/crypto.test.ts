import { describe, expect, it } from 'vitest';

import vectors from '../../../../../../../../packages/electron-client-ipc/src/streaming/__fixtures__/identity/vectors.json';
import { signStreamIdentity, streamPairingCode, verifyStreamIdentity } from '../crypto';

const seedOf = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));

const publisherFields = {
  fingerprint: vectors.publisher.fingerprint,
  ownDeviceId: vectors.publisherDeviceId,
  peerDeviceId: vectors.viewerDeviceId,
  role: 'publisher' as const,
  sessionId: vectors.sessionId,
};

describe('signStreamIdentity', () => {
  it('signs the shared vector the way every engine does', () => {
    expect(signStreamIdentity(publisherFields, seedOf(vectors.publisher.seed))).toEqual({
      publicKey: vectors.publisher.publicKey,
      sig: vectors.publisher.signature,
      v: 1,
    });
  });
});

describe('verifyStreamIdentity', () => {
  const identity = {
    publicKey: vectors.publisher.publicKey,
    sig: vectors.publisher.signature,
    v: 1 as const,
  };

  it('accepts the vector', () => {
    expect(verifyStreamIdentity(publisherFields, identity)).toBe(true);
  });

  it.each([
    ['another session', { sessionId: 'another' }],
    ['the other role', { role: 'viewer' as const }],
    ['another device', { ownDeviceId: 'someone-else' }],
    ['another peer', { peerDeviceId: 'someone-else' }],
    ['a swapped fingerprint', { fingerprint: vectors.viewer.fingerprint }],
  ])('refuses %s', (_name, change) => {
    expect(verifyStreamIdentity({ ...publisherFields, ...change }, identity)).toBe(false);
  });

  it('refuses a signature from another key', () => {
    expect(
      verifyStreamIdentity(publisherFields, { ...identity, publicKey: vectors.viewer.publicKey }),
    ).toBe(false);
  });

  it('refuses a key written with its spare bits set, though it decodes to the same bytes', () => {
    expect(Buffer.from(vectors.nonCanonicalPublisherKey, 'base64url')).toEqual(
      Buffer.from(vectors.publisher.publicKey, 'base64url'),
    );
    expect(
      verifyStreamIdentity(publisherFields, {
        publicKey: vectors.nonCanonicalPublisherKey,
        sig: vectors.publisher.signature,
        v: 1,
      }),
    ).toBe(false);
  });

  it('refuses garbage instead of throwing', () => {
    expect(verifyStreamIdentity(publisherFields, { ...identity, sig: 'A'.repeat(86) })).toBe(false);
  });
});

describe('streamPairingCode', () => {
  it('gives both ends the same six digits', () => {
    expect(
      streamPairingCode({
        publisherKey: vectors.publisher.publicKey,
        sessionId: vectors.sessionId,
        viewerKey: vectors.viewer.publicKey,
      }),
    ).toBe(vectors.pairingCode);
  });
});
