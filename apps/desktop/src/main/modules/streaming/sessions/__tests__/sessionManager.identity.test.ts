import { sdpFingerprint } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import vectors from '../../../../../../../../packages/electron-client-ipc/src/streaming/__fixtures__/identity/vectors.json';
import { signStreamIdentity, streamPairingCode } from '../../identity/crypto';
import { PeerIdentities, type PeerIdentityRecord } from '../../identity/peerIdentities';
import { StreamingSessionManager } from '../sessionManager';
import { FakeGateway, FakeHost } from './fakes';

const ICE = [{ urls: ['stun:stun.cloudflare.com:3478'] }];
const PUBLISHER = vectors.publisherDeviceId;
const VIEWER = vectors.viewerDeviceId;
const seed = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const OTHER_SEED = 'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7';

/** The description the publisher (or viewer) device sends, signed with `seedHex` unless `unsigned`. */
const description = (
  side: 'publisher' | 'viewer',
  sessionId: string,
  options: { seedHex?: string; sdp?: string; unsigned?: boolean } = {},
) => {
  const sdp = options.sdp ?? vectors[side].sdp;
  const type = side === 'publisher' ? 'offer' : 'answer';
  const payload: Record<string, unknown> = { sdp, type };
  if (!options.unsigned) {
    payload.identity = signStreamIdentity(
      {
        fingerprint: sdpFingerprint(vectors[side].sdp)!,
        ownDeviceId: side === 'publisher' ? PUBLISHER : VIEWER,
        peerDeviceId: side === 'publisher' ? VIEWER : PUBLISHER,
        role: side,
        sessionId,
      },
      seed(options.seedHex ?? vectors[side].seed),
    );
  }
  return {
    fromDeviceId: side === 'publisher' ? PUBLISHER : VIEWER,
    kind: type,
    payload,
    sessionId,
  } as const;
};

const memory = () => {
  let value: Record<string, PeerIdentityRecord> = {};
  return { read: () => value, write: (next: Record<string, PeerIdentityRecord>) => (value = next) };
};

describe('StreamingSessionManager device identity', () => {
  let gateway: FakeGateway;
  let hosts: FakeHost[];
  let ended: Array<{ reason: string; sessionId: string }>;
  let peers: PeerIdentities;

  const managerAs = (self: 'publisher' | 'viewer', signs = true) => {
    const manager = new StreamingSessionManager({
      createHost: () => {
        const host = new FakeHost();
        hosts.push(host);
        return host;
      },
      identity: {
        ownDeviceId: () => (self === 'publisher' ? PUBLISHER : VIEWER),
        ownPublicKey: () => (signs ? vectors[self].publicKey : undefined),
        peers,
        sign: (fields) =>
          signs ? signStreamIdentity(fields, seed(vectors[self].seed)) : undefined,
      },
      onEnded: (sessionId, reason) => ended.push({ reason, sessionId }),
    });
    manager.attachGateway(gateway);
    return manager;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    gateway = new FakeGateway();
    hosts = [];
    ended = [];
    peers = new PeerIdentities(memory());
  });

  afterEach(() => vi.useRealTimers());

  const signalsTo = (host: FakeHost) =>
    host.commands.filter((command) => command.type === 'signal');
  const identityOf = (host: FakeHost) =>
    host.commands.filter((command) => command.type === 'identity').at(-1);

  describe('as the viewer', () => {
    const open = (options: { retrust?: boolean } = {}) => {
      const manager = managerAs('viewer');
      const { sessionId } = manager.openViewer(PUBLISHER, options);
      gateway.deliver({ fromDeviceId: PUBLISHER, iceServers: ICE, kind: 'ice_servers', sessionId });
      return { manager, sessionId };
    };

    it('remembers the key of a publisher it meets for the first time, and passes the offer on', () => {
      const { sessionId } = open();
      gateway.deliver(description('publisher', sessionId));

      expect(signalsTo(hosts[0])).toHaveLength(1);
      expect(peers.get(PUBLISHER)).toMatchObject({
        publicKey: vectors.publisher.publicKey,
        verified: 'tofu',
      });
      expect(identityOf(hosts[0])).toEqual({
        identity: {
          pairingCode: streamPairingCode({
            publisherKey: vectors.publisher.publicKey,
            sessionId,
            viewerKey: vectors.viewer.publicKey,
          }),
          status: 'verified',
        },
        type: 'identity',
      });
    });

    it('signs the answer it sends with its own key', () => {
      const { sessionId } = open();
      gateway.deliver(description('publisher', sessionId));
      hosts[0].emit({
        message: { kind: 'description', sdp: vectors.viewer.sdp, type: 'answer' },
        type: 'signal',
      });

      const answer = gateway.sent.find((signal) => signal.kind === 'answer');
      expect(answer?.payload).toMatchObject({
        identity: { publicKey: vectors.viewer.publicKey, v: 1 },
        sdp: vectors.viewer.sdp,
      });
    });

    it('ends the session when a pinned publisher signs with another key', () => {
      peers.pin(PUBLISHER, vectors.publisher.publicKey, 1);
      const { sessionId } = open();
      gateway.deliver(description('publisher', sessionId, { seedHex: OTHER_SEED }));

      expect(signalsTo(hosts[0])).toEqual([]);
      expect(ended).toEqual([{ reason: 'identity_changed', sessionId }]);
      expect(peers.get(PUBLISHER)?.publicKey).toBe(vectors.publisher.publicKey);
    });

    it('ends the session when a pinned publisher stops signing', () => {
      peers.pin(PUBLISHER, vectors.publisher.publicKey, 1);
      const { sessionId } = open();
      gateway.deliver(description('publisher', sessionId, { unsigned: true }));

      expect(signalsTo(hosts[0])).toEqual([]);
      expect(ended).toEqual([{ reason: 'identity_changed', sessionId }]);
    });

    it('ends the session when the fingerprint in the SDP is not the one signed', () => {
      const { sessionId } = open();
      gateway.deliver(description('publisher', sessionId, { sdp: vectors.viewer.sdp }));

      expect(signalsTo(hosts[0])).toEqual([]);
      expect(ended).toEqual([{ reason: 'identity_invalid', sessionId }]);
      expect(peers.get(PUBLISHER)).toBeUndefined();
    });

    it('lets an unsigned publisher it never saw through as unverified', () => {
      const { sessionId } = open();
      gateway.deliver(description('publisher', sessionId, { unsigned: true }));

      expect(signalsTo(hosts[0])).toHaveLength(1);
      expect(identityOf(hosts[0])).toEqual({ identity: { status: 'unsigned' }, type: 'identity' });
      expect(peers.get(PUBLISHER)).toBeUndefined();
    });

    it('goes on with a changed key only when asked to trust it again, without pinning it yet', () => {
      peers.pin(PUBLISHER, vectors.publisher.publicKey, 1);
      const { sessionId } = open({ retrust: true });
      gateway.deliver(description('publisher', sessionId, { seedHex: OTHER_SEED }));

      expect(ended).toEqual([]);
      expect(signalsTo(hosts[0])).toHaveLength(1);
      expect(identityOf(hosts[0])).toMatchObject({ identity: { status: 'changed' } });
      expect(
        (identityOf(hosts[0]) as { identity: { pairingCode?: string } }).identity.pairingCode,
      ).toMatch(/^\d{6}$/);
      expect(peers.get(PUBLISHER)?.publicKey).toBe(vectors.publisher.publicKey);
    });

    it('ends the session when a later offer drops the signature the first one had', () => {
      const { sessionId } = open();
      gateway.deliver(description('publisher', sessionId));
      gateway.deliver(description('publisher', sessionId, { unsigned: true }));

      expect(signalsTo(hosts[0])).toHaveLength(1);
      expect(ended).toEqual([{ reason: 'identity_changed', sessionId }]);
    });

    it('checks an offer that arrives before the ICE servers too', () => {
      peers.pin(PUBLISHER, vectors.publisher.publicKey, 1);
      const manager = managerAs('viewer');
      const { sessionId } = manager.openViewer(PUBLISHER);
      gateway.deliver(description('publisher', sessionId, { seedHex: OTHER_SEED }));

      expect(ended).toEqual([{ reason: 'identity_changed', sessionId }]);
    });
  });

  describe('as the publisher', () => {
    const open = () => {
      const manager = managerAs('publisher');
      const sessionId = 'session-from-viewer';
      gateway.deliver({ fromDeviceId: VIEWER, iceServers: ICE, kind: 'open', sessionId });
      return { manager, sessionId };
    };

    it('signs its offer', () => {
      const { sessionId } = open();
      hosts[0].emit({
        message: { kind: 'description', sdp: vectors.publisher.sdp, type: 'offer' },
        type: 'signal',
      });
      const sent = gateway.sent.find((signal) => signal.kind === 'offer');
      expect(sent).toMatchObject({
        payload: { identity: { publicKey: vectors.publisher.publicKey } },
        sessionId,
        targetDeviceId: VIEWER,
      });
    });

    it('sends its offer unsigned when it has no identity to sign with', () => {
      managerAs('publisher', false);
      gateway.deliver({ fromDeviceId: VIEWER, iceServers: ICE, kind: 'open', sessionId: 's' });
      hosts[0].emit({
        message: { kind: 'description', sdp: vectors.publisher.sdp, type: 'offer' },
        type: 'signal',
      });
      expect(gateway.sent.find((signal) => signal.kind === 'offer')?.payload).toEqual({
        sdp: vectors.publisher.sdp,
        type: 'offer',
      });
    });

    it('keeps a viewer whose key changed, for the consent dialog to warn about', () => {
      peers.pin(VIEWER, vectors.viewer.publicKey, 1);
      const { manager, sessionId } = open();
      gateway.deliver(description('viewer', sessionId, { seedHex: OTHER_SEED }));

      expect(ended).toEqual([]);
      expect(signalsTo(hosts[0])).toHaveLength(1);
      expect(identityOf(hosts[0])).toMatchObject({ identity: { status: 'changed' } });
      expect(manager.identityOf(sessionId)).toMatchObject({ status: 'changed' });
      expect(peers.get(VIEWER)?.publicKey).toBe(vectors.viewer.publicKey);
    });

    it('ends the session on a signature that does not verify', () => {
      const { sessionId } = open();
      gateway.deliver(description('viewer', sessionId, { sdp: vectors.publisher.sdp }));
      expect(ended).toEqual([{ reason: 'identity_invalid', sessionId }]);
    });
  });
});
