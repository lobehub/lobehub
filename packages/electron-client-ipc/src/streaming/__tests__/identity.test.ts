import { describe, expect, it } from 'vitest';

import vectors from '../__fixtures__/identity/vectors.json';
import {
  sdpFingerprint,
  STREAM_IDENTITY_CONTEXT,
  streamIdentityMessage,
  streamIdentityOf,
  streamIdentitySchema,
  streamPairingInput,
  withStreamIdentity,
} from '../identity';

const fields = {
  fingerprint: vectors.publisher.fingerprint,
  ownDeviceId: vectors.publisherDeviceId,
  peerDeviceId: vectors.viewerDeviceId,
  role: 'publisher' as const,
  sessionId: vectors.sessionId,
};

describe('streamIdentityMessage', () => {
  it('builds the bytes every engine signs', () => {
    expect(streamIdentityMessage(fields)).toBe(vectors.publisher.message);
    expect(
      streamIdentityMessage({
        fingerprint: vectors.viewer.fingerprint,
        ownDeviceId: vectors.viewerDeviceId,
        peerDeviceId: vectors.publisherDeviceId,
        role: 'viewer',
        sessionId: vectors.sessionId,
      }),
    ).toBe(vectors.viewer.message);
    expect(vectors.publisher.message.startsWith(`${STREAM_IDENTITY_CONTEXT}\n`)).toBe(true);
  });

  it.each(['sessionId', 'ownDeviceId', 'peerDeviceId', 'fingerprint'] as const)(
    'refuses a %s that could shift the other fields',
    (field) => {
      expect(() => streamIdentityMessage({ ...fields, [field]: 'a\nb' })).toThrow();
      expect(() => streamIdentityMessage({ ...fields, [field]: '' })).toThrow();
    },
  );
});

describe('sdpFingerprint', () => {
  it('reads and normalizes the fingerprint of an SDP', () => {
    expect(sdpFingerprint(vectors.publisher.sdp)).toBe(vectors.publisher.fingerprint);
    expect(sdpFingerprint(vectors.viewer.sdp)).toBe(vectors.viewer.fingerprint);
  });

  it('accepts the same fingerprint repeated on every media section', () => {
    const line = vectors.publisher.sdp.split('\r\n').find((l) => l.startsWith('a=fingerprint'))!;
    const sdp = `${vectors.publisher.sdp}m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n${line}\r\n`;
    expect(sdpFingerprint(sdp)).toBe(vectors.publisher.fingerprint);
  });

  it('gives nothing for an SDP without a fingerprint, with two different ones, or a weak hash', () => {
    expect(sdpFingerprint('v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n')).toBeUndefined();
    const other = vectors.viewer.sdp.split('\r\n').find((l) => l.startsWith('a=fingerprint'))!;
    expect(sdpFingerprint(`${vectors.publisher.sdp}${other}\r\n`)).toBeUndefined();
    expect(
      sdpFingerprint(
        'a=fingerprint:sha-1 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33\r\n',
      ),
    ).toBeUndefined();
    expect(sdpFingerprint('a=fingerprint:sha-256 zz:11\r\n')).toBeUndefined();
  });
});

describe('streamPairingInput', () => {
  it('orders the keys by role, so both ends hash the same text', () => {
    expect(
      streamPairingInput({
        publisherKey: vectors.publisher.publicKey,
        sessionId: vectors.sessionId,
        viewerKey: vectors.viewer.publicKey,
      }),
    ).toBe(vectors.pairingInput);
  });
});

describe('the identity in a description payload', () => {
  const identity = {
    publicKey: vectors.publisher.publicKey,
    sig: vectors.publisher.signature,
    v: 1 as const,
  };

  it('rides next to sdp and type, and is read back', () => {
    const payload = withStreamIdentity({ sdp: 'x', type: 'offer' }, identity);
    expect(payload).toEqual({ identity, sdp: 'x', type: 'offer' });
    expect(streamIdentityOf(payload)).toEqual(identity);
  });

  it('reads nothing from a payload without one or with a malformed one', () => {
    expect(streamIdentityOf({ sdp: 'x', type: 'offer' })).toBeUndefined();
    expect(streamIdentityOf({ identity: { ...identity, v: 2 } })).toBeUndefined();
    expect(streamIdentityOf({ identity: { ...identity, publicKey: 'short' } })).toBeUndefined();
    expect(streamIdentityOf(null)).toBeUndefined();
  });

  it('accepts exactly a 32-byte key and a 64-byte signature', () => {
    expect(streamIdentitySchema.safeParse(identity).success).toBe(true);
    expect(
      streamIdentitySchema.safeParse({ ...identity, sig: identity.sig.slice(1) }).success,
    ).toBe(false);
  });
});

describe('sdpFingerprint on unusual lines', () => {
  it.each(
    vectors.fingerprintCases.map((c) => [JSON.stringify(c.sdp), c.sdp, c.fingerprint] as const),
  )('reads %s as every engine does', (_name, sdp, fingerprint) => {
    expect(sdpFingerprint(sdp) ?? null).toBe(fingerprint);
  });
});
