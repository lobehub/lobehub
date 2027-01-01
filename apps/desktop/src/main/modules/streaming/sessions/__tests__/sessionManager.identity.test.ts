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

  let saved: Array<[string, string]>;
  let paired: string[];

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
      onPairCredential: (sessionId) => paired.push(sessionId),
      viewerCredentials: {
        get: (id) => (id === PUBLISHER ? 'stored' : undefined),
        save: (...args) => saved.push(args),
      },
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
    saved = [];
    paired = [];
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
        unattendedCredential: 'stored',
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

    it('asks the publisher to compare digits when trusting a changed key again', () => {
      open({ retrust: true });
      expect(hosts[0].commands[0]).toEqual({
        confirmCode: true,
        iceServers: ICE,
        role: 'viewer',
        type: 'start',
      });
    });

    it('ends the session when a later offer drops the signature the first one had', () => {
      const { sessionId } = open();
      gateway.deliver(description('publisher', sessionId));
      gateway.deliver(description('publisher', sessionId, { unsigned: true }));

      expect(signalsTo(hosts[0])).toHaveLength(1);
      expect(ended).toEqual([{ reason: 'identity_changed', sessionId }]);
    });

    it('hands its credential to the host only once the publisher proved who it is', () => {
      const { sessionId } = open();
      expect(hosts[0].commands[0]).toEqual({ iceServers: ICE, role: 'viewer', type: 'start' });
      gateway.deliver(description('publisher', sessionId));
      expect(identityOf(hosts[0])).toMatchObject({ unattendedCredential: 'stored' });
    });

    it('keeps its credential to itself with a publisher that did not sign', () => {
      const { sessionId } = open();
      gateway.deliver(description('publisher', sessionId, { unsigned: true }));
      expect(identityOf(hosts[0])).toEqual({ identity: { status: 'unsigned' }, type: 'identity' });
    });

    it('keeps a new credential from a verified publisher, and trusts its key as compared', () => {
      const { sessionId } = open();
      gateway.deliver(description('publisher', sessionId));
      hosts[0].emit({ credential: 'fresh', type: 'unattended-credential' });
      expect(saved).toEqual([[PUBLISHER, 'fresh']]);
      expect(peers.get(PUBLISHER)?.verified).toBe('code');
    });

    it('keeps no credential from a publisher it is still deciding whether to trust again', () => {
      peers.pin(PUBLISHER, vectors.publisher.publicKey, 1);
      const { sessionId } = open({ retrust: true });
      gateway.deliver(description('publisher', sessionId, { seedHex: OTHER_SEED }));
      hosts[0].emit({ credential: 'fresh', type: 'unattended-credential' });
      expect(saved).toEqual([]);
    });

    it('checks an offer that arrives before the ICE servers too', () => {
      peers.pin(PUBLISHER, vectors.publisher.publicKey, 1);
      const manager = managerAs('viewer');
      const { sessionId } = manager.openViewer(PUBLISHER);
      gateway.deliver(description('publisher', sessionId, { seedHex: OTHER_SEED }));

      expect(ended).toEqual([{ reason: 'identity_changed', sessionId }]);
    });
  });

  describe('pairing, as the viewer', () => {
    const pair = (sessionId?: string) => {
      const manager = managerAs('viewer');
      const opened = manager.openViewer(PUBLISHER, { purpose: 'pair', sessionId });
      gateway.deliver({
        fromDeviceId: PUBLISHER,
        iceServers: ICE,
        kind: 'ice_servers',
        sessionId: opened.sessionId,
      });
      return opened.sessionId;
    };

    it('opens with the session id of the invite it answers', () => {
      expect(pair('invited-session-1')).toBe('invited-session-1');
      expect(gateway.sent[0]).toEqual({
        kind: 'open',
        sessionId: 'invited-session-1',
        targetDeviceId: PUBLISHER,
      });
    });

    it('keeps the credential and the key as compared, and says the pairing is done', () => {
      const sessionId = pair();
      gateway.deliver(description('publisher', sessionId));
      hosts[0].emit({ credential: 'fresh', type: 'unattended-credential' });
      expect(saved).toEqual([[PUBLISHER, 'fresh']]);
      expect(peers.get(PUBLISHER)).toMatchObject({
        publicKey: vectors.publisher.publicKey,
        verified: 'code',
      });
      expect(paired).toEqual([sessionId]);
    });

    it('goes on with a publisher whose key changed: the digits are compared there', () => {
      peers.pin(PUBLISHER, vectors.publisher.publicKey, 1);
      const sessionId = pair();
      gateway.deliver(description('publisher', sessionId, { seedHex: OTHER_SEED }));
      expect(ended).toEqual([]);
      hosts[0].emit({ credential: 'fresh', type: 'unattended-credential' });
      expect(saved).toEqual([[PUBLISHER, 'fresh']]);
      expect(peers.get(PUBLISHER)?.publicKey).not.toBe(vectors.publisher.publicKey);
      expect(peers.get(PUBLISHER)?.verified).toBe('code');
      expect(paired).toEqual([sessionId]);
    });

    it('keeps nothing from a publisher that did not sign', () => {
      const sessionId = pair();
      gateway.deliver(description('publisher', sessionId, { unsigned: true }));
      hosts[0].emit({ credential: 'fresh', type: 'unattended-credential' });
      expect(saved).toEqual([]);
      expect(paired).toEqual([]);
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

    it('asks about the desktop with what the viewer signature showed, and tells the viewer to show its digits', async () => {
      const authorizeDesktop = vi.fn(
        async (...args: [string, string, string | undefined, unknown, (() => void)?]) => {
          args[4]?.();
          return { granted: true };
        },
      );
      const manager = new StreamingSessionManager({
        authorizeDesktop,
        createHost: () => {
          const host = new FakeHost();
          hosts.push(host);
          return host;
        },
        identity: {
          ownDeviceId: () => PUBLISHER,
          ownPublicKey: () => vectors.publisher.publicKey,
          peers,
          sign: (fields) => signStreamIdentity(fields, seed(vectors.publisher.seed)),
        },
      });
      manager.attachGateway(gateway);
      const sessionId = 'session-consent';
      gateway.deliver({ fromDeviceId: VIEWER, iceServers: ICE, kind: 'open', sessionId });
      hosts[0].emit({
        message: { kind: 'description', sdp: vectors.publisher.sdp, type: 'offer' },
        type: 'signal',
      });
      gateway.deliver(description('viewer', sessionId));
      hosts[0].emit({
        confirmCode: true,
        credential: 'old',
        requestId: 7,
        type: 'consent-request',
        viewerName: 'Air',
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(authorizeDesktop).toHaveBeenCalledWith(
        VIEWER,
        'Air',
        'old',
        {
          confirmCode: true,
          pairingCode: streamPairingCode({
            publisherKey: vectors.publisher.publicKey,
            sessionId,
            viewerKey: vectors.viewer.publicKey,
          }),
          peerKey: vectors.viewer.publicKey,
          status: 'verified',
        },
        expect.any(Function),
        expect.any(AbortSignal),
      );
      expect(hosts[0].commands).toContainEqual({
        requestId: 7,
        state: 'confirm-code',
        type: 'consent-progress',
      });
    });

    it('asks about Simulators apart from the desktop, with what the viewer signature showed', async () => {
      const authorizeDesktop = vi.fn(async () => ({ granted: false }));
      const authorizeSimulator = vi.fn(async () => ({ granted: true }));
      const manager = new StreamingSessionManager({
        authorizeDesktop,
        authorizeSimulator,
        createHost: () => {
          const host = new FakeHost();
          hosts.push(host);
          return host;
        },
        identity: {
          ownDeviceId: () => PUBLISHER,
          ownPublicKey: () => vectors.publisher.publicKey,
          peers,
          sign: (fields) => signStreamIdentity(fields, seed(vectors.publisher.seed)),
        },
      });
      manager.attachGateway(gateway);
      const sessionId = 'session-simulator';
      gateway.deliver({ fromDeviceId: VIEWER, iceServers: ICE, kind: 'open', sessionId });
      gateway.deliver(description('viewer', sessionId));
      hosts[0].emit({
        requestId: 2,
        scope: 'simulator',
        type: 'consent-request',
        viewerName: 'Air',
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(authorizeDesktop).not.toHaveBeenCalled();
      expect(authorizeSimulator).toHaveBeenCalledWith(
        VIEWER,
        'Air',
        expect.objectContaining({ peerKey: vectors.viewer.publicKey, status: 'verified' }),
        expect.any(Function),
        expect.any(AbortSignal),
      );
      expect(hosts[0].commands.at(-1)).toEqual({
        granted: true,
        requestId: 2,
        type: 'consent-result',
      });
    });

    it('ends the session on a signature that does not verify', () => {
      const { sessionId } = open();
      gateway.deliver(description('viewer', sessionId, { sdp: vectors.publisher.sdp }));
      expect(ended).toEqual([{ reason: 'identity_invalid', sessionId }]);
    });
  });

  describe('after a key change, an abandoned dialog and an early offer', () => {
    const viewerOpen = (options: { iceFirst?: boolean; retrust?: boolean } = {}) => {
      const manager = managerAs('viewer');
      const { sessionId } = manager.openViewer(PUBLISHER, options);
      if (options.iceFirst !== false)
        gateway.deliver({
          fromDeviceId: PUBLISHER,
          iceServers: ICE,
          kind: 'ice_servers',
          sessionId,
        });
      return sessionId;
    };

    it('keeps a publisher key it trusted again once the person there allowed the session', () => {
      peers.pin(PUBLISHER, vectors.publisher.publicKey, 1);
      const sessionId = viewerOpen({ retrust: true });
      gateway.deliver(description('publisher', sessionId, { seedHex: OTHER_SEED }));
      const newKey = (
        description('publisher', sessionId, { seedHex: OTHER_SEED }).payload.identity as {
          publicKey: string;
        }
      ).publicKey;
      hosts[0].emit({ type: 'code-confirmed' });
      expect(peers.get(PUBLISHER)).toMatchObject({ publicKey: newKey, verified: 'code' });
      expect(identityOf(hosts[0])).toMatchObject({ identity: { status: 'verified' } });
      hosts[0].emit({ credential: 'fresh', type: 'unattended-credential' });
      expect(saved).toEqual([[PUBLISHER, 'fresh']]);
    });

    it('trusts nothing new on a grant in a session it did not open to trust again', () => {
      peers.pin(PUBLISHER, vectors.publisher.publicKey, 1);
      const sessionId = viewerOpen();
      gateway.deliver(description('publisher', sessionId));
      hosts[0].emit({ type: 'code-confirmed' });
      expect(peers.get(PUBLISHER)).toMatchObject({
        publicKey: vectors.publisher.publicKey,
        verified: 'tofu',
      });
    });

    it('hands the credential to a host started after the offer it checked', () => {
      const sessionId = viewerOpen({ iceFirst: false });
      gateway.deliver(description('publisher', sessionId));
      expect(hosts[0].commands).toEqual([]);
      gateway.deliver({ fromDeviceId: PUBLISHER, iceServers: ICE, kind: 'ice_servers', sessionId });
      expect(hosts[0].commands.map((command) => command.type)).toEqual([
        'start',
        'identity',
        'signal',
      ]);
      expect(identityOf(hosts[0])).toMatchObject({ unattendedCredential: 'stored' });
    });

    const publisherWith = (deps: Record<string, unknown>, signs = true) => {
      const manager = new StreamingSessionManager({
        createHost: () => {
          const host = new FakeHost();
          hosts.push(host);
          return host;
        },
        identity: {
          ownDeviceId: () => PUBLISHER,
          ownPublicKey: () => vectors.publisher.publicKey,
          peers,
          sign: (fields) =>
            signs ? signStreamIdentity(fields, seed(vectors.publisher.seed)) : undefined,
        },
        ...deps,
      });
      manager.attachGateway(gateway);
      const sessionId = 'session-publisher';
      gateway.deliver({ fromDeviceId: VIEWER, iceServers: ICE, kind: 'open', sessionId });
      hosts[0].emit({
        message: { kind: 'description', sdp: vectors.publisher.sdp, type: 'offer' },
        type: 'signal',
      });
      gateway.deliver(description('viewer', sessionId));
      return { manager, sessionId };
    };

    it('remembers no viewer key on its answer alone: only the consent path pins one', () => {
      publisherWith({});
      expect(peers.get(VIEWER)).toBeUndefined();
    });

    it('closes the consent dialog when the session ends, so a late answer trusts nothing', async () => {
      let signal: AbortSignal | undefined;
      const authorizeDesktop = vi.fn(
        (
          _id: string,
          _name: string,
          _credential: unknown,
          _identity: unknown,
          _onCode: unknown,
          ended: AbortSignal,
        ) => {
          signal = ended;
          return new Promise<{ granted: boolean }>(() => {});
        },
      );
      const { manager, sessionId } = publisherWith({ authorizeDesktop });
      hosts[0].emit({ requestId: 1, type: 'consent-request', viewerName: 'Air' });
      await vi.advanceTimersByTimeAsync(0);
      expect(signal?.aborted).toBe(false);
      manager.close(sessionId);
      expect(signal?.aborted).toBe(true);
    });

    it('shows no digits when its own offer went out unsigned: the viewer could not show them', async () => {
      const authorizeDesktop = vi.fn(async () => ({ granted: false }));
      publisherWith({ authorizeDesktop }, false);
      hosts[0].emit({ requestId: 1, type: 'consent-request', viewerName: 'Air' });
      await vi.advanceTimersByTimeAsync(0);
      const identity = (authorizeDesktop.mock.calls[0] as unknown[])[3] as { pairingCode?: string };
      expect(identity.pairingCode).toBeUndefined();
    });
  });
});
