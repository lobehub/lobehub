import { randomUUID } from 'node:crypto';

import type {
  StreamIceServer,
  StreamRelayQuota,
  StreamSignalDeliveryMessage,
  StreamSignalMessage,
} from '@lobechat/device-gateway-client';
import type { MessagePortMain } from 'electron';

import type { ConsentIdentity, DesktopConsentResult } from '../consent/desktopConsent';
import type { PublishingSessionInfo } from '../consent/publishingPresence';
import type { HostCommand, HostEvent, PublishingSource } from '../host/hostCommands';
import type { SignalMessage } from '../transport/signaling';
import {
  checkDescription,
  hostIdentity,
  type SessionIdentity,
  signDescription,
  type StreamIdentityDeps,
} from './sessionIdentity';
import { fromStreamSignal, toStreamSignal } from './signalPayload';

/** The personal Device Gateway connection, as far as streaming needs it. */
export interface GatewayLink {
  readonly connected: boolean;
  onStreamSignal: (listener: (message: StreamSignalDeliveryMessage) => void) => void;
  sendStreamSignal: (signal: Omit<StreamSignalMessage, 'type'>) => void;
}

/** One stream host utility process. */
export interface HostHandle {
  kill: () => void;
  onEvent: (listener: (event: HostEvent) => void) => void;
  send: (command: HostCommand, transfer?: MessagePortMain[]) => void;
}

interface Session {
  /** Runs until the peer connection first connects. */
  connectTimer?: NodeJS.Timeout;
  disconnectTimer?: NodeJS.Timeout;
  hasRelay?: boolean;
  host: HostHandle;
  id: string;
  /** What the peer's signed descriptions showed so far; undefined before the first one. */
  identity?: SessionIdentity;
  localNetworkBlocked?: boolean;
  localNetworkTimer?: NodeJS.Timeout;
  /** The key this end signed its descriptions with. */
  ownKey?: string;
  /** The other device's id, as stamped by the gateway. */
  peer: string;
  /** Signals that arrived before the host was started. */
  pending: SignalMessage[];
  pendingOpen?: boolean;
  /** Viewer role: connect through TURN only. */
  relayOnly?: boolean;
  /** The plan's relay limits for this session, from the gateway. */
  relayQuota?: StreamRelayQuota;
  /** The gateway gave this session no relay, so a network that needs one cannot connect. */
  relayUnavailable?: boolean;
  /** Viewer role: the next open while the PC asks to turn remote control on. */
  reopenTimer?: NodeJS.Timeout;
  /** Viewer role: the person chose to compare digits with a publisher whose key changed. */
  retrust?: boolean;
  role: 'publisher' | 'viewer';
  /** Publisher role: what the viewer is shown. */
  source?: PublishingSource;
  started: boolean;
  startedAt: number;
  /** Publisher role: the viewer's name from its hello; set once it has connected. */
  viewerName?: string;
}

export interface StreamingSessionDeps {
  /** Publisher role: may `viewerDeviceId` stream this Mac's desktop? */
  authorizeDesktop?: (
    viewerDeviceId: string,
    viewerName: string,
    credential: string | undefined,
    identity: ConsentIdentity,
    /** Tells the viewer to show its digits: the person here is about to compare them. */
    onCode: () => void,
  ) => Promise<DesktopConsentResult>;
  /** Publisher role: may `viewerDeviceId` stream this Mac's Simulators? Absent: always. */
  authorizeSimulator?: (
    viewerDeviceId: string,
    viewerName: string,
    identity: ConsentIdentity,
  ) => Promise<{ granted: boolean }>;
  /**
   * Publisher role: whether this desktop publishes at all (see publishesDesktop). An open from a
   * viewer is turned down without starting a host when it does not; absent means it does.
   */
  canPublish?: () => boolean;
  createHost: () => HostHandle;
  /** Signs this end's descriptions and checks the peer's; absent, descriptions pass unsigned. */
  identity?: StreamIdentityDeps;
  log?: (message: string) => void;
  now?: () => number;
  onEnded?: (sessionId: string, reason: string) => void;
  onLocalNetworkDenied?: (role: Session['role']) => void;
  /** Publisher role: guide the person at this Mac to a permission streaming lacks. */
  onPermissionNeeded?: (permission: 'accessibility' | 'screen') => void;
  /** Publisher role: the connected viewers changed, for the streaming indicator. */
  onPublishingChanged?: (sessions: PublishingSessionInfo[]) => void;
  /**
   * Publisher role: the code an open is turned down with when `canPublish` says no, for the viewer
   * to word (see publishRefusal); `publishing_unavailable` when absent.
   */
  refusal?: (viewerDeviceId: string) => string;
  /** Viewer role: unattended credentials issued by the publishers, per publisher device. */
  viewerCredentials?: {
    get: (publisherDeviceId: string) => string | undefined;
    save: (publisherDeviceId: string, credential: string) => void;
  };
}

/** How long ICE may stay disconnected before the session is given up. */
const DISCONNECT_GRACE_MS = 10_000;

/**
 * How long a session may take to connect at all. The peer can stay silent for good: a gateway
 * without the streaming relay drops the open, and so does a desktop too old to publish.
 */
export const CONNECT_TIMEOUT_MS = 30_000;

/** Viewer role: how often to open again while the PC asks to turn remote control on. */
export const REOPEN_WHILE_ASKING_MS = 2000;

// A session macOS keeps off the local network may still connect through a reflexive or relayed
// candidate; past this it ends with what to allow instead of waiting out the connect timeout.
const LOCAL_NETWORK_GRACE_MS = 5000;

/**
 * Runs streaming sessions in the main process: relays signaling between Device Gateway and each
 * session's stream host, holds early signals until the host is started, and ends a session when the
 * peer closes or rejects, when it never connects, when its connection stays down, or when the app
 * signs out. It also answers the hosts' requests that need the main process: desktop consent,
 * keeping a viewer's unattended credential, and the publishing state behind the streaming
 * indicator.
 */
export class StreamingSessionManager {
  private gateway?: GatewayLink;
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly deps: StreamingSessionDeps) {}

  attachGateway(gateway: GatewayLink) {
    this.gateway = gateway;
    gateway.onStreamSignal((message) => this.onSignal(message));
  }

  /** Starts viewing `targetDeviceId`; the caller wires the viewer window to the returned host. */
  openViewer(
    targetDeviceId: string,
    options: { relayOnly?: boolean; retrust?: boolean } = {},
  ): { host: HostHandle; sessionId: string } {
    if (!this.gateway) throw new Error('Device Gateway is not connected');
    const session = this.create(randomUUID(), 'viewer', targetDeviceId);
    session.relayOnly = options.relayOnly;
    session.retrust = options.retrust;
    session.pendingOpen = true;
    this.gatewayConnected();
    this.log(session, options.relayOnly ? 'opened, relay only' : 'opened');
    return { host: session.host, sessionId: session.id };
  }

  /** Flush only unsent opens. Replaying an active open would replace the publisher. */
  gatewayConnected() {
    if (!this.gateway?.connected) return;
    for (const session of this.sessions.values()) {
      if (!session.pendingOpen) continue;
      session.pendingOpen = false;
      this.gateway.sendStreamSignal({
        kind: 'open',
        sessionId: session.id,
        targetDeviceId: session.peer,
      });
    }
  }

  /** Ends one session from this side, telling the peer. */
  close(sessionId: string, reason = 'closed') {
    const session = this.sessions.get(sessionId);
    if (session) this.end(session, reason, true);
  }

  stopAll(reason: string) {
    // A Map tolerates deleting the entry being visited.
    for (const session of this.sessions.values()) this.end(session, reason, true);
  }

  private create(id: string, role: Session['role'], peer: string): Session {
    const session: Session = {
      host: this.deps.createHost(),
      id,
      peer,
      pending: [],
      role,
      started: false,
      startedAt: (this.deps.now ?? Date.now)(),
    };
    session.host.onEvent((event) => this.onHostEvent(session, event));
    session.connectTimer = setTimeout(
      () => this.end(session, this.failedToConnect(session, 'connect_timeout'), true),
      CONNECT_TIMEOUT_MS,
    );
    this.sessions.set(id, session);
    return session;
  }

  private start(session: Session, iceServers: StreamIceServer[]) {
    session.hasRelay =
      !session.relayUnavailable &&
      iceServers.some(({ urls }) => [urls].flat().some((url) => /^turns?:/i.test(url)));
    session.host.send({
      ...(session.role === 'viewer' && session.retrust && { confirmCode: true }),
      iceServers,
      relayOnly: session.relayOnly,
      relayQuota: session.relayQuota,
      role: session.role,
      type: 'start',
      // A viewer without identities presents its credential at once, as it always did; one with
      // them only once the publisher proved it holds the key it was pinned with (acceptIdentity).
      unattendedCredential:
        session.role === 'viewer' && !this.deps.identity
          ? this.deps.viewerCredentials?.get(session.peer)
          : undefined,
    });
    session.started = true;
    for (const message of session.pending.splice(0)) session.host.send({ message, type: 'signal' });
  }

  private onSignal(message: StreamSignalDeliveryMessage) {
    if (message.kind === 'open') {
      if (this.deps.canPublish && !this.deps.canPublish()) {
        const reason = this.deps.refusal?.(message.fromDeviceId) ?? 'publishing_unavailable';
        this.deps.log?.(
          `stream session ${message.sessionId}: open from ${message.fromDeviceId} turned down: ${reason}`,
        );
        this.gateway?.sendStreamSignal({
          kind: 'reject',
          payload: { reason },
          sessionId: message.sessionId,
          targetDeviceId: message.fromDeviceId,
        });
        return;
      }
      // A viewer reopening (after a reload or reconnect) replaces its previous session.
      for (const session of this.sessions.values()) {
        if (session.role === 'publisher' && session.peer === message.fromDeviceId)
          this.end(session, 'replaced', false);
      }
      const publisher = this.create(message.sessionId, 'publisher', message.fromDeviceId);
      publisher.relayUnavailable = message.relayUnavailable;
      publisher.relayQuota = message.relayQuota;
      this.log(publisher, `opened by ${message.fromDeviceId}, ${this.describeIce(message)}`);
      this.start(publisher, message.iceServers ?? []);
      return;
    }

    const session = this.sessions.get(message.sessionId);
    if (!session || session.peer !== message.fromDeviceId) return;
    switch (message.kind) {
      case 'ice_servers': {
        if (session.role === 'viewer' && !session.started) {
          session.relayUnavailable = message.relayUnavailable;
          session.relayQuota = message.relayQuota;
          this.log(session, this.describeIce(message));
          this.start(session, message.iceServers ?? []);
        }
        return;
      }
      case 'reject': {
        const payload = message.payload;
        const reason =
          typeof payload === 'object' &&
          payload !== null &&
          'reason' in payload &&
          typeof payload.reason === 'string'
            ? payload.reason
            : 'rejected';
        this.log(session, `rejected: ${reason}`);
        if (reason === 'remote_control_asking' && session.role === 'viewer') {
          this.waitForPc(session);
          return;
        }
        // The Mac's LobeHub is restarting: nobody there signs until it is back. Open again within
        // the connect deadline, without waiting longer for it.
        if (reason === 'publisher_app_away' && session.role === 'viewer') {
          this.reopenSoon(session);
          return;
        }
        this.end(session, reason, false);
        return;
      }
      case 'close': {
        this.end(session, 'peer_closed', false);
        return;
      }
      default: {
        const signal = fromStreamSignal(message.kind, message.payload);
        if (!signal) return;
        if (signal.kind === 'description' && !this.acceptIdentity(session, message.payload)) return;
        if (session.started) session.host.send({ message: signal, type: 'signal' });
        else session.pending.push(signal);
      }
    }
  }

  private onHostEvent(session: Session, event: HostEvent) {
    if (!this.sessions.has(session.id)) return;
    if (event.type === 'signal') {
      const signal = toStreamSignal(event.message);
      if (event.message.kind === 'description' && this.deps.identity) {
        const signed = signDescription(this.deps.identity, session, {
          sdp: event.message.sdp,
          type: event.message.type,
        });
        signal.payload = signed.payload;
        session.ownKey = signed.ownKey ?? session.ownKey;
      }
      this.gateway?.sendStreamSignal({
        ...signal,
        sessionId: session.id,
        targetDeviceId: session.peer,
      });
      return;
    }
    switch (event.type) {
      case 'exited': {
        this.end(session, 'host_exited', true);
        return;
      }
      case 'consent-request': {
        void this.answerConsent(session, event);
        return;
      }
      case 'publishing': {
        if (session.role !== 'publisher') return;
        session.viewerName = event.viewerName;
        session.source = event.source;
        this.publishingChanged();
        return;
      }
      case 'unattended-credential': {
        if (session.role !== 'viewer') return;
        if (!this.deps.identity) {
          this.deps.viewerCredentials?.save(session.peer, event.credential);
          return;
        }
        // Issued only after both screens showed the same digits: keep it, and the key as compared.
        if (session.identity?.status !== 'verified') return;
        this.deps.identity.peers.upgrade(session.peer, session.identity.peerKey);
        this.deps.viewerCredentials?.save(session.peer, event.credential);
        return;
      }
      case 'permission-needed': {
        if (session.role === 'publisher') this.deps.onPermissionNeeded?.(event.permission);
        return;
      }
      case 'local-network-blocked': {
        if (!session.connectTimer || session.localNetworkBlocked) return;
        // One unreachable interface (including a VPN route) does not rule out TURN.
        // Let ICE finish checking the relay within the normal connect deadline.
        if (session.hasRelay) return;
        session.localNetworkBlocked = true;
        this.log(session, 'macOS refused local network traffic');
        session.localNetworkTimer = setTimeout(
          () => this.endLocalNetworkDenied(session),
          LOCAL_NETWORK_GRACE_MS,
        );
        return;
      }
    }
    this.log(session, `peer ${event.state}`);
    clearTimeout(session.disconnectTimer);
    session.disconnectTimer = undefined;
    if (event.state === 'connected') {
      clearTimeout(session.connectTimer);
      session.connectTimer = undefined;
      clearTimeout(session.localNetworkTimer);
      session.localNetworkTimer = undefined;
      session.localNetworkBlocked = false;
    } else if (event.state === 'disconnected') {
      session.disconnectTimer = setTimeout(
        () => this.end(session, 'connection_lost', true),
        DISCONNECT_GRACE_MS,
      );
    } else if (event.state === 'failed') {
      this.end(
        session,
        session.connectTimer
          ? this.failedToConnect(session, 'connection_failed')
          : 'connection_failed',
        true,
      );
    }
  }

  /** What the consent decision needs of the viewer's identity in this session. */
  private consentIdentity(session: Session, confirmCode: boolean | undefined): ConsentIdentity {
    const identity = session.identity ?? { status: 'unsigned' as const };
    const peerKey = 'peerKey' in identity ? identity.peerKey : undefined;
    const ownKey = session.ownKey ?? this.deps.identity?.ownPublicKey();
    const { pairingCode } = hostIdentity(session, identity, ownKey);
    return {
      ...(confirmCode && { confirmCode: true }),
      ...(pairingCode && { pairingCode }),
      ...(peerKey && { peerKey }),
      status: identity.status,
    };
  }

  /** What the peer's device identity showed in this session so far. */
  identityOf(sessionId: string): SessionIdentity | undefined {
    return this.sessions.get(sessionId)?.identity;
  }

  /**
   * Checks the identity on a description from the peer before its host sees it. A viewer ends the
   * session when the publisher's key changed (unless the person asked to compare digits); a
   * publisher goes on and leaves it to the consent dialog, which no longer honours that viewer's
   * credential. A signature that does not verify ends the session either way.
   */
  private acceptIdentity(session: Session, payload: unknown): boolean {
    if (!this.deps.identity) return true;
    const result = checkDescription(this.deps.identity, session, payload, session.identity);
    if (!result.ok) {
      this.log(session, `peer identity: ${result.reason}`);
      this.end(session, result.reason, true);
      return false;
    }
    if (result.identity.status === 'changed' && session.role === 'viewer' && !session.retrust) {
      this.log(session, 'peer identity: changed');
      this.end(session, 'identity_changed', true);
      return false;
    }
    const changed = session.identity?.status !== result.identity.status;
    session.identity = result.identity;
    if (changed) this.log(session, `peer identity: ${result.identity.status}`);
    const credential =
      session.role === 'viewer' && result.identity.status === 'verified'
        ? this.deps.viewerCredentials?.get(session.peer)
        : undefined;
    session.host.send({
      identity: hostIdentity(
        session,
        result.identity,
        session.ownKey ?? this.deps.identity.ownPublicKey(),
      ),
      type: 'identity',
      ...(credential && { unattendedCredential: credential }),
    });
    return true;
  }

  private failedToConnect(session: Session, reason: string) {
    if (session.localNetworkBlocked) return 'local_network_denied';
    return session.relayUnavailable ? 'relay_unavailable' : reason;
  }

  // The publisher rejects rather than closes so its viewer knows which Mac to fix.
  private endLocalNetworkDenied(session: Session) {
    if (session.role === 'viewer') {
      this.end(session, 'local_network_denied', true);
      return;
    }
    this.gateway?.sendStreamSignal({
      kind: 'reject',
      payload: { reason: 'peer_local_network_denied' },
      sessionId: session.id,
      targetDeviceId: session.peer,
    });
    this.end(session, 'local_network_denied', false);
  }

  private describeIce(message: StreamSignalDeliveryMessage) {
    const count = Array.isArray(message.iceServers) ? message.iceServers.length : 0;
    return `${count} ICE server(s)${message.relayUnavailable ? ', no relay' : ''}`;
  }

  private log(session: Session, message: string) {
    this.deps.log?.(`stream session ${session.id} (${session.role}): ${message}`);
  }

  private async answerConsent(
    session: Session,
    request: Extract<HostEvent, { type: 'consent-request' }>,
  ) {
    const requestId = request.requestId;
    if (request.scope === 'simulator') {
      const answer =
        session.role !== 'publisher'
          ? { granted: false }
          : this.deps.authorizeSimulator
            ? await this.deps
                .authorizeSimulator(
                  session.peer,
                  request.viewerName,
                  this.consentIdentity(session, undefined),
                )
                .catch(() => ({ granted: false }))
            : { granted: true };
      if (!this.sessions.has(session.id)) return;
      session.host.send({ granted: answer.granted, requestId, type: 'consent-result' });
      return;
    }
    const result =
      session.role === 'publisher' && this.deps.authorizeDesktop
        ? await this.deps
            .authorizeDesktop(
              session.peer,
              request.viewerName,
              request.credential,
              this.consentIdentity(session, request.confirmCode),
              () => {
                if (this.sessions.has(session.id))
                  session.host.send({ requestId, state: 'confirm-code', type: 'consent-progress' });
              },
            )
            .catch(() => ({ granted: false }))
        : { granted: false };
    if (!this.sessions.has(session.id)) return;
    session.host.send({ ...result, requestId: request.requestId, type: 'consent-result' });
  }

  private publishingChanged() {
    this.deps.onPublishingChanged?.(
      [...this.sessions.values()].flatMap((session) =>
        session.role === 'publisher' && session.viewerName !== undefined
          ? [
              {
                id: session.id,
                source: session.source,
                startedAt: session.startedAt,
                viewerName: session.viewerName,
              },
            ]
          : [],
      ),
    );
  }

  /**
   * The PC is asking its user to turn remote control on: the viewer is told so and opens the same
   * session again every few seconds, until the service's publisher answers or the PC says no. Each
   * `remote_control_asking` starts the connect clock again; a PC that stops saying it times out.
   */
  private waitForPc(session: Session) {
    session.host.send({ reason: 'remote_control_asking', type: 'waiting' });
    clearTimeout(session.connectTimer);
    session.connectTimer = setTimeout(
      () => this.end(session, this.failedToConnect(session, 'connect_timeout'), true),
      CONNECT_TIMEOUT_MS,
    );
    this.reopenSoon(session);
  }

  /** Sends the same session's open again in a moment. */
  private reopenSoon(session: Session) {
    clearTimeout(session.reopenTimer);
    session.reopenTimer = setTimeout(() => {
      if (!this.sessions.has(session.id)) return;
      this.gateway?.sendStreamSignal({
        kind: 'open',
        sessionId: session.id,
        targetDeviceId: session.peer,
      });
    }, REOPEN_WHILE_ASKING_MS);
  }

  private end(session: Session, reason: string, notifyPeer: boolean) {
    if (!this.sessions.delete(session.id)) return;
    if (session.viewerName !== undefined) this.publishingChanged();
    clearTimeout(session.connectTimer);
    clearTimeout(session.reopenTimer);
    clearTimeout(session.disconnectTimer);
    clearTimeout(session.localNetworkTimer);
    if (notifyPeer && !session.pendingOpen)
      this.gateway?.sendStreamSignal({
        kind: 'close',
        sessionId: session.id,
        targetDeviceId: session.peer,
      });
    session.host.send({ reason, type: 'stop' });
    this.deps.onEnded?.(session.id, reason);
    if (reason === 'local_network_denied') this.deps.onLocalNetworkDenied?.(session.role);
  }
}
