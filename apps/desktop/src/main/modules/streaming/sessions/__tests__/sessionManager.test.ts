import type {
  StreamSignalDeliveryMessage,
  StreamSignalMessage,
} from '@lobechat/device-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HostCommand, HostEvent } from '../../host/hostCommands';
import { type GatewayLink, type HostHandle, StreamingSessionManager } from '../sessionManager';

const ICE = [{ urls: ['stun:stun.cloudflare.com:3478'] }];

class FakeGateway implements GatewayLink {
  connected = true;
  readonly sent: Array<Omit<StreamSignalMessage, 'type'>> = [];
  private listener?: (message: StreamSignalDeliveryMessage) => void;
  onStreamSignal(listener: (message: StreamSignalDeliveryMessage) => void) {
    this.listener = listener;
  }
  sendStreamSignal(signal: Omit<StreamSignalMessage, 'type'>) {
    this.sent.push(signal);
  }
  deliver(message: Omit<StreamSignalDeliveryMessage, 'type'>) {
    this.listener?.({ ...message, type: 'stream_signal' });
  }
}

class FakeHost implements HostHandle {
  readonly commands: HostCommand[] = [];
  killed = false;
  private listener?: (event: HostEvent) => void;
  send(command: HostCommand) {
    this.commands.push(command);
  }
  onEvent(listener: (event: HostEvent) => void) {
    this.listener = listener;
  }
  kill() {
    this.killed = true;
  }
  emit(event: HostEvent) {
    this.listener?.(event);
  }
}

const offer = { kind: 'offer', payload: { sdp: 'v=0 offer', type: 'offer' } } as const;

describe('StreamingSessionManager', () => {
  let gateway: FakeGateway;
  let hosts: FakeHost[];
  let manager: StreamingSessionManager;
  let ended: Array<{ reason: string; sessionId: string }>;
  let localNetworkDenied: Array<'publisher' | 'viewer'>;
  let permissionsNeeded: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    gateway = new FakeGateway();
    hosts = [];
    ended = [];
    localNetworkDenied = [];
    permissionsNeeded = [];
    manager = new StreamingSessionManager({
      createHost: () => {
        const host = new FakeHost();
        hosts.push(host);
        return host;
      },
      onEnded: (sessionId, reason) => ended.push({ reason, sessionId }),
      onLocalNetworkDenied: (role) => localNetworkDenied.push(role),
      onPermissionNeeded: (permission) => permissionsNeeded.push(permission),
    });
    manager.attachGateway(gateway);
  });

  afterEach(() => vi.useRealTimers());

  describe('as the viewer', () => {
    it('says an open that only pairs is a pairing, so the gateway keeps a remote view of that computer', () => {
      manager.openViewer('pc');
      manager.openViewer('pc', { purpose: 'pair', sessionId: 'pair-0001' });
      expect(gateway.sent.filter((signal) => signal.kind === 'open').at(-1)).toEqual({
        kind: 'open',
        payload: { purpose: 'pair' },
        sessionId: 'pair-0001',
        targetDeviceId: 'pc',
      });
    });

    it('hands the app a reject for a session it does not hold: the answer to an invite', () => {
      const strays: unknown[][] = [];
      const inviting = new StreamingSessionManager({
        createHost: () => new FakeHost(),
        onStrayReject: (...args) => strays.push(args),
      });
      const link = new FakeGateway();
      inviting.attachGateway(link);
      link.deliver({
        fromDeviceId: 'air',
        kind: 'reject',
        payload: { reason: 'target_offline' },
        sessionId: 'invite-1',
      });
      expect(strays).toEqual([['invite-1', 'air', 'target_offline']]);
    });

    it('waits while the PC asks to turn remote control on, opening again until it answers', () => {
      const { sessionId } = manager.openViewer('pc');
      gateway.deliver({ fromDeviceId: 'pc', iceServers: ICE, kind: 'ice_servers', sessionId });
      const reject = (reason: string) =>
        gateway.deliver({ fromDeviceId: 'pc', kind: 'reject', payload: { reason }, sessionId });
      reject('remote_control_asking');
      expect(ended).toEqual([]);
      expect(hosts[0].commands.at(-1)).toEqual({
        reason: 'remote_control_asking',
        type: 'waiting',
      });
      vi.advanceTimersByTime(2000);
      expect(gateway.sent.filter((signal) => signal.kind === 'open')).toEqual([
        { kind: 'open', sessionId, targetDeviceId: 'pc' },
        { kind: 'open', sessionId, targetDeviceId: 'pc' },
      ]);
      // Waiting for the person at the PC does not count against connecting.
      reject('remote_control_asking');
      vi.advanceTimersByTime(29_000);
      expect(ended).toEqual([]);
      reject('remote_control_declined');
      expect(ended).toEqual([{ reason: 'remote_control_declined', sessionId }]);
    });

    it('opens again while the Mac is away from its app, within the connect deadline', () => {
      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({ fromDeviceId: 'mac', iceServers: ICE, kind: 'ice_servers', sessionId });
      const away = () =>
        gateway.deliver({
          fromDeviceId: 'mac',
          kind: 'reject',
          payload: { reason: 'publisher_app_away' },
          sessionId,
        });
      away();
      expect(ended).toEqual([]);
      vi.advanceTimersByTime(2000);
      expect(gateway.sent.filter((signal) => signal.kind === 'open')).toHaveLength(2);
      // Unlike a PC asking its user, an app that never comes back runs out the connect clock.
      away();
      vi.advanceTimersByTime(29_000);
      expect(ended).toEqual([{ reason: 'connect_timeout', sessionId }]);
    });

    it('gives up waiting once the PC stops answering that it asks', () => {
      const { sessionId } = manager.openViewer('pc');
      gateway.deliver({ fromDeviceId: 'pc', iceServers: ICE, kind: 'ice_servers', sessionId });
      gateway.deliver({
        fromDeviceId: 'pc',
        kind: 'reject',
        payload: { reason: 'remote_control_asking' },
        sessionId,
      });
      vi.advanceTimersByTime(31_000);
      expect(ended).toEqual([{ reason: 'connect_timeout', sessionId }]);
    });

    it('opens through the gateway, starts once ICE servers arrive, and holds signals until then', () => {
      const { sessionId } = manager.openViewer('mac');
      expect(gateway.sent).toEqual([{ kind: 'open', sessionId, targetDeviceId: 'mac' }]);

      gateway.deliver({ fromDeviceId: 'mac', sessionId, ...offer });
      expect(hosts[0].commands).toEqual([]);

      gateway.deliver({ fromDeviceId: 'mac', iceServers: ICE, kind: 'ice_servers', sessionId });
      expect(hosts[0].commands).toEqual([
        { iceServers: ICE, role: 'viewer', type: 'start' },
        { message: { kind: 'description', sdp: 'v=0 offer', type: 'offer' }, type: 'signal' },
      ]);
    });

    it("hands the streaming process the plan's relay limits from the gateway", () => {
      const relayQuota = { bitrateMbps: 8, fileBytes: 52_428_800, remainingBytes: 1_000 };
      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({
        fromDeviceId: 'mac',
        iceServers: ICE,
        kind: 'ice_servers',
        relayQuota,
        sessionId,
      });
      expect(hosts[0].commands).toEqual([
        { iceServers: ICE, relayQuota, role: 'viewer', type: 'start' },
      ]);
    });

    it('starts only the session asked for it through the relay', () => {
      const relayed = manager.openViewer('mac', { relayOnly: true });
      const direct = manager.openViewer('mini');
      gateway.deliver({
        fromDeviceId: 'mac',
        iceServers: ICE,
        kind: 'ice_servers',
        sessionId: relayed.sessionId,
      });
      gateway.deliver({
        fromDeviceId: 'mini',
        iceServers: ICE,
        kind: 'ice_servers',
        sessionId: direct.sessionId,
      });
      expect(hosts[0].commands).toEqual([
        { iceServers: ICE, relayOnly: true, role: 'viewer', type: 'start' },
      ]);
      expect(hosts[1].commands).toEqual([{ iceServers: ICE, role: 'viewer', type: 'start' }]);
    });

    it('forwards its own answer and candidates to the publisher', () => {
      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({ fromDeviceId: 'mac', iceServers: ICE, kind: 'ice_servers', sessionId });
      hosts[0].emit({
        message: { kind: 'description', sdp: 'v=0 answer', type: 'answer' },
        type: 'signal',
      });
      hosts[0].emit({
        message: { candidate: 'candidate:1', kind: 'candidate', mid: 'video' },
        type: 'signal',
      });
      expect(gateway.sent.slice(1)).toEqual([
        {
          kind: 'answer',
          payload: { sdp: 'v=0 answer', type: 'answer' },
          sessionId,
          targetDeviceId: 'mac',
        },
        {
          kind: 'candidate',
          payload: { candidate: 'candidate:1', mid: 'video' },
          sessionId,
          targetDeviceId: 'mac',
        },
      ]);
    });

    it('gives up after 30 seconds when the publisher never answers, and tells it', () => {
      // A gateway without the streaming relay, or a publisher on an older desktop, stays silent.
      const { sessionId } = manager.openViewer('mac');
      vi.advanceTimersByTime(29_999);
      expect(ended).toEqual([]);

      vi.advanceTimersByTime(1);
      expect(ended).toEqual([{ reason: 'connect_timeout', sessionId }]);
      expect(gateway.sent.at(-1)).toEqual({ kind: 'close', sessionId, targetDeviceId: 'mac' });
      expect(hosts[0].commands.at(-1)).toEqual({ reason: 'connect_timeout', type: 'stop' });
    });

    it('blames the missing relay when a session without one cannot connect', () => {
      const failed = manager.openViewer('mac').sessionId;
      gateway.deliver({
        fromDeviceId: 'mac',
        iceServers: ICE,
        kind: 'ice_servers',
        relayUnavailable: true,
        sessionId: failed,
      });
      hosts[0].emit({ state: 'failed', type: 'peer-state' });

      const timedOut = manager.openViewer('mac').sessionId;
      gateway.deliver({
        fromDeviceId: 'mac',
        iceServers: ICE,
        kind: 'ice_servers',
        relayUnavailable: true,
        sessionId: timedOut,
      });
      vi.advanceTimersByTime(30_000);

      expect(ended).toEqual([
        { reason: 'relay_unavailable', sessionId: failed },
        { reason: 'relay_unavailable', sessionId: timedOut },
      ]);
    });

    it('keeps its own reason for a session without relay that had connected', () => {
      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({
        fromDeviceId: 'mac',
        iceServers: ICE,
        kind: 'ice_servers',
        relayUnavailable: true,
        sessionId,
      });
      hosts[0].emit({ state: 'connected', type: 'peer-state' });
      hosts[0].emit({ state: 'failed', type: 'peer-state' });
      expect(ended).toEqual([{ reason: 'connection_failed', sessionId }]);
    });

    it('holds open while waiting for authentication and sends it only once', () => {
      gateway.connected = false;
      const { sessionId } = manager.openViewer('mac');
      expect(gateway.sent).toEqual([]);
      gateway.connected = true;
      manager.gatewayConnected();
      manager.gatewayConnected();
      expect(gateway.sent).toEqual([{ kind: 'open', sessionId, targetDeviceId: 'mac' }]);
    });

    it('allows a slow relay to connect after an unreachable interface', () => {
      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({
        fromDeviceId: 'mac',
        iceServers: [{ urls: 'turns:relay.example.com' }],
        kind: 'ice_servers',
        sessionId,
      });
      hosts[0].emit({ type: 'local-network-blocked' });
      vi.advanceTimersByTime(8000);
      hosts[0].emit({ state: 'connected', type: 'peer-state' });
      vi.advanceTimersByTime(60_000);
      expect(ended).toEqual([]);
      expect(localNetworkDenied).toEqual([]);
    });

    it('ends early and blames this Mac when it cannot reach the local network', () => {
      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({ fromDeviceId: 'mac', iceServers: ICE, kind: 'ice_servers', sessionId });
      hosts[0].emit({ type: 'local-network-blocked' });

      vi.advanceTimersByTime(4999);
      expect(ended).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(ended).toEqual([{ reason: 'local_network_denied', sessionId }]);
      expect(gateway.sent.at(-1)).toEqual({ kind: 'close', sessionId, targetDeviceId: 'mac' });
      expect(localNetworkDenied).toEqual(['viewer']);
    });

    it('keeps a session the local network blocked when it still connects another way', () => {
      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({ fromDeviceId: 'mac', iceServers: ICE, kind: 'ice_servers', sessionId });
      hosts[0].emit({ type: 'local-network-blocked' });
      vi.advanceTimersByTime(2000);
      hosts[0].emit({ state: 'connected', type: 'peer-state' });
      vi.advanceTimersByTime(60_000);
      expect(ended).toEqual([]);
    });

    it('blames the local network before the missing relay', () => {
      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({
        fromDeviceId: 'mac',
        iceServers: ICE,
        kind: 'ice_servers',
        relayUnavailable: true,
        sessionId,
      });
      hosts[0].emit({ type: 'local-network-blocked' });
      hosts[0].emit({ state: 'failed', type: 'peer-state' });
      expect(ended).toEqual([{ reason: 'local_network_denied', sessionId }]);
    });

    it('keeps a session that connected in time, however long it then runs', () => {
      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({ fromDeviceId: 'mac', iceServers: ICE, kind: 'ice_servers', sessionId });
      vi.advanceTimersByTime(20_000);
      hosts[0].emit({ state: 'connected', type: 'peer-state' });
      vi.advanceTimersByTime(120_000);
      expect(ended).toEqual([]);
    });

    it('ends when the gateway or the publisher rejects', () => {
      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({
        fromDeviceId: 'mac',
        kind: 'reject',
        payload: { reason: 'busy' },
        sessionId,
      });
      expect(ended).toEqual([{ reason: 'busy', sessionId }]);
      expect(hosts[0].commands.at(-1)).toEqual({ reason: 'busy', type: 'stop' });
    });
  });

  describe('as the publisher', () => {
    it('guides the person at this Mac to the permission streaming is missing', () => {
      gateway.deliver({
        fromDeviceId: 'laptop',
        iceServers: ICE,
        kind: 'open',
        sessionId: 'session-1',
      });
      hosts[0].emit({ permission: 'screen', type: 'permission-needed' });
      hosts[0].emit({ permission: 'accessibility', type: 'permission-needed' });
      expect(permissionsNeeded).toEqual(['screen', 'accessibility']);

      const { sessionId } = manager.openViewer('mac');
      gateway.deliver({ fromDeviceId: 'mac', iceServers: ICE, kind: 'ice_servers', sessionId });
      hosts[1].emit({ permission: 'screen', type: 'permission-needed' });
      expect(permissionsNeeded).toHaveLength(2);
    });

    it('tells the viewer when this Mac cannot reach the local network', () => {
      gateway.deliver({
        fromDeviceId: 'laptop',
        iceServers: ICE,
        kind: 'open',
        sessionId: 'session-1',
      });
      hosts[0].emit({ type: 'local-network-blocked' });
      vi.advanceTimersByTime(5000);

      expect(ended).toEqual([{ reason: 'local_network_denied', sessionId: 'session-1' }]);
      expect(gateway.sent).toEqual([
        {
          kind: 'reject',
          payload: { reason: 'peer_local_network_denied' },
          sessionId: 'session-1',
          targetDeviceId: 'laptop',
        },
      ]);
      expect(localNetworkDenied).toEqual(['publisher']);
    });

    it('starts a publisher host for an incoming open and answers through the gateway', () => {
      gateway.deliver({
        fromDeviceId: 'laptop',
        iceServers: ICE,
        kind: 'open',
        sessionId: 'session-1',
      });
      expect(hosts[0].commands).toEqual([{ iceServers: ICE, role: 'publisher', type: 'start' }]);
      hosts[0].emit({
        message: { kind: 'description', sdp: 'v=0 offer', type: 'offer' },
        type: 'signal',
      });
      expect(gateway.sent).toEqual([
        {
          kind: 'offer',
          payload: { sdp: 'v=0 offer', type: 'offer' },
          sessionId: 'session-1',
          targetDeviceId: 'laptop',
        },
      ]);
    });

    it('replaces its previous session when the same viewer opens again', () => {
      gateway.deliver({
        fromDeviceId: 'laptop',
        iceServers: ICE,
        kind: 'open',
        sessionId: 'session-1',
      });
      gateway.deliver({
        fromDeviceId: 'laptop',
        iceServers: ICE,
        kind: 'open',
        sessionId: 'session-2',
      });
      expect(hosts[0].commands.at(-1)).toMatchObject({ type: 'stop' });
      expect(hosts[1].commands).toEqual([{ iceServers: ICE, role: 'publisher', type: 'start' }]);
    });
  });

  it('ignores signals from a device that is not the session peer', () => {
    gateway.deliver({
      fromDeviceId: 'laptop',
      iceServers: ICE,
      kind: 'open',
      sessionId: 'session-1',
    });
    gateway.deliver({ fromDeviceId: 'intruder', sessionId: 'session-1', ...offer });
    gateway.deliver({
      fromDeviceId: 'laptop',
      kind: 'answer',
      payload: { sdp: 1 },
      sessionId: 'session-1',
    });
    expect(hosts[0].commands).toHaveLength(1);
  });

  it('ends a session whose connection stays down for 10 seconds and tells the peer', () => {
    gateway.deliver({
      fromDeviceId: 'laptop',
      iceServers: ICE,
      kind: 'open',
      sessionId: 'session-1',
    });
    hosts[0].emit({ state: 'disconnected', type: 'peer-state' });
    vi.advanceTimersByTime(9000);
    hosts[0].emit({ state: 'connected', type: 'peer-state' });
    vi.advanceTimersByTime(5000);
    expect(ended).toEqual([]);

    hosts[0].emit({ state: 'disconnected', type: 'peer-state' });
    vi.advanceTimersByTime(10_001);
    expect(ended).toEqual([{ reason: 'connection_lost', sessionId: 'session-1' }]);
    expect(gateway.sent.at(-1)).toEqual({
      kind: 'close',
      sessionId: 'session-1',
      targetDeviceId: 'laptop',
    });
    expect(hosts[0].killed || hosts[0].commands.at(-1)?.type === 'stop').toBe(true);
  });

  describe('consent, credentials and presence', () => {
    const open = (deps: Partial<ConstructorParameters<typeof StreamingSessionManager>[0]>) => {
      const local = new StreamingSessionManager({
        createHost: () => {
          const host = new FakeHost();
          hosts.push(host);
          return host;
        },
        now: () => 5000,
        ...deps,
      });
      local.attachGateway(gateway);
      return local;
    };
    const flush = () => vi.advanceTimersByTimeAsync(0);

    it("asks the main process about the desktop with the gateway's sender id and answers the host", async () => {
      const authorizeDesktop = vi.fn(async () => ({ credential: 'cred', granted: true }));
      open({ authorizeDesktop });
      gateway.deliver({
        fromDeviceId: 'laptop',
        iceServers: ICE,
        kind: 'open',
        sessionId: 'session-1',
      });
      hosts[0].emit({
        credential: 'old',
        requestId: 3,
        type: 'consent-request',
        viewerName: 'Air',
      });
      await flush();
      expect(authorizeDesktop).toHaveBeenCalledWith(
        'laptop',
        'Air',
        'old',
        { status: 'unsigned' },
        expect.any(Function),
        expect.any(AbortSignal),
      );
      expect(hosts[0].commands.at(-1)).toEqual({
        credential: 'cred',
        granted: true,
        requestId: 3,
        type: 'consent-result',
      });
    });

    it('refuses the desktop when no one can be asked or asking fails', async () => {
      open({
        authorizeDesktop: async () => {
          throw new Error('no dialog');
        },
      });
      gateway.deliver({
        fromDeviceId: 'laptop',
        iceServers: ICE,
        kind: 'open',
        sessionId: 'session-1',
      });
      hosts[0].emit({ requestId: 1, type: 'consent-request', viewerName: 'Air' });
      await flush();
      expect(hosts[0].commands.at(-1)).toEqual({
        granted: false,
        requestId: 1,
        type: 'consent-result',
      });
    });

    it('presents and keeps the credential of each publisher as the viewer without identities', () => {
      const saved: Array<[string, string]> = [];
      const local = open({
        viewerCredentials: {
          get: (id) => (id === 'mac' ? 'stored' : undefined),
          save: (...args) => saved.push(args),
        },
      });
      const { sessionId } = local.openViewer('mac');
      gateway.deliver({ fromDeviceId: 'mac', iceServers: ICE, kind: 'ice_servers', sessionId });
      const host = hosts.at(-1)!;
      expect(host.commands[0]).toEqual({
        iceServers: ICE,
        role: 'viewer',
        type: 'start',
        unattendedCredential: 'stored',
      });
      host.emit({ credential: 'fresh', type: 'unattended-credential' });
      expect(saved).toEqual([['mac', 'fresh']]);
    });

    it('lists connected viewers for the indicator until their sessions end', () => {
      const changes: unknown[] = [];
      const local = open({ onPublishingChanged: (sessions) => changes.push(sessions) });
      gateway.deliver({
        fromDeviceId: 'laptop',
        iceServers: ICE,
        kind: 'open',
        sessionId: 'session-1',
      });
      expect(changes).toEqual([]);
      hosts[0].emit({ type: 'publishing', viewerName: 'Air' });
      hosts[0].emit({ source: { kind: 'display' }, type: 'publishing', viewerName: 'Air' });
      local.close('session-1', 'disconnected_on_host');
      expect(changes).toEqual([
        [{ id: 'session-1', source: undefined, startedAt: 5000, viewerName: 'Air' }],
        [{ id: 'session-1', source: { kind: 'display' }, startedAt: 5000, viewerName: 'Air' }],
        [],
      ]);
      expect(gateway.sent.at(-1)).toEqual({
        kind: 'close',
        sessionId: 'session-1',
        targetDeviceId: 'laptop',
      });
    });
  });

  it('ends the session and tells the peer when its stream host exits', () => {
    gateway.deliver({
      fromDeviceId: 'laptop',
      iceServers: ICE,
      kind: 'open',
      sessionId: 'session-1',
    });
    hosts[0].emit({ code: 1, type: 'exited' });
    expect(ended).toEqual([{ reason: 'host_exited', sessionId: 'session-1' }]);
    expect(gateway.sent.at(-1)).toEqual({
      kind: 'close',
      sessionId: 'session-1',
      targetDeviceId: 'laptop',
    });
  });

  it('ends at once when the peer closes, and closes every session on stopAll', () => {
    gateway.deliver({
      fromDeviceId: 'laptop',
      iceServers: ICE,
      kind: 'open',
      sessionId: 'session-1',
    });
    gateway.deliver({ fromDeviceId: 'laptop', kind: 'close', sessionId: 'session-1' });
    expect(ended).toEqual([{ reason: 'peer_closed', sessionId: 'session-1' }]);

    const { sessionId } = manager.openViewer('mac');
    manager.stopAll('signed_out');
    expect(ended.at(-1)).toEqual({ reason: 'signed_out', sessionId });
    expect(gateway.sent.at(-1)).toEqual({ kind: 'close', sessionId, targetDeviceId: 'mac' });
  });

  it('turns down an open on a desktop that does not publish, without starting a host', () => {
    const quiet = new FakeGateway();
    const started: FakeHost[] = [];
    const off = new StreamingSessionManager({
      canPublish: () => false,
      createHost: () => {
        const host = new FakeHost();
        started.push(host);
        return host;
      },
    });
    off.attachGateway(quiet);
    quiet.deliver({ fromDeviceId: 'viewer', iceServers: ICE, kind: 'open', sessionId: 's1' });
    expect(started).toEqual([]);
    expect(quiet.sent).toEqual([
      {
        kind: 'reject',
        payload: { reason: 'publishing_unavailable' },
        sessionId: 's1',
        targetDeviceId: 'viewer',
      },
    ]);
  });

  it('turns an open down with the reason the desktop gives, and logs it', () => {
    const quiet = new FakeGateway();
    const lines: string[] = [];
    const off = new StreamingSessionManager({
      canPublish: () => false,
      createHost: () => new FakeHost(),
      log: (line) => lines.push(line),
      refusal: (viewer) => (viewer === 'viewer' ? 'remote_control_off' : 'publishing_unavailable'),
    });
    off.attachGateway(quiet);
    quiet.deliver({ fromDeviceId: 'viewer', iceServers: ICE, kind: 'open', sessionId: 's1' });
    expect(quiet.sent).toEqual([
      {
        kind: 'reject',
        payload: { reason: 'remote_control_off' },
        sessionId: 's1',
        targetDeviceId: 'viewer',
      },
    ]);
    expect(lines).toEqual(['stream session s1: open from viewer turned down: remote_control_off']);
  });

  it('hands an invite to pair to the app, starting nothing itself, even on a desktop that does not publish', () => {
    const quiet = new FakeGateway();
    const started: FakeHost[] = [];
    const invites: unknown[][] = [];
    const off = new StreamingSessionManager({
      canPublish: () => false,
      createHost: () => {
        const host = new FakeHost();
        started.push(host);
        return host;
      },
      onInvite: (...args) => invites.push(args),
    });
    off.attachGateway(quiet);
    quiet.deliver({
      fromDeviceId: 'studio',
      kind: 'invite',
      payload: { purpose: 'pair' },
      sessionId: 'invite-1',
    });
    expect(invites).toEqual([['studio', 'invite-1', { purpose: 'pair' }]]);
    expect(started).toEqual([]);
    expect(quiet.sent).toEqual([]);
  });
});
