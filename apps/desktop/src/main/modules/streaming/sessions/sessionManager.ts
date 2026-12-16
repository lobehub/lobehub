import { randomUUID } from 'node:crypto';

import type {
  StreamIceServer,
  StreamSignalDeliveryMessage,
  StreamSignalMessage,
} from '@lobechat/device-gateway-client';
import type { MessagePortMain } from 'electron';

import type { HostCommand, HostEvent } from '../host/hostCommands';
import type { SignalMessage } from '../transport/signaling';
import { fromStreamSignal, toStreamSignal } from './signalPayload';

/** The personal Device Gateway connection, as far as streaming needs it. */
export interface GatewayLink {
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
  disconnectTimer?: NodeJS.Timeout;
  host: HostHandle;
  id: string;
  /** The other device's id, as stamped by the gateway. */
  peer: string;
  /** Signals that arrived before the host was started. */
  pending: SignalMessage[];
  role: 'publisher' | 'viewer';
  started: boolean;
}

/** How long ICE may stay disconnected before the session is given up. */
const DISCONNECT_GRACE_MS = 10_000;

/**
 * Runs streaming sessions in the main process: relays signaling between Device Gateway and each
 * session's stream host, holds early signals until the host is started, and ends a session when the
 * peer closes or rejects, when its connection stays down, or when the app signs out.
 */
export class StreamingSessionManager {
  private gateway?: GatewayLink;
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly deps: {
      createHost: () => HostHandle;
      onEnded?: (sessionId: string, reason: string) => void;
      /** A viewer asked to stream this device; resolve false to refuse (consent, busy). */
      onPublishRequest?: (peerDeviceId: string) => boolean;
    },
  ) {}

  attachGateway(gateway: GatewayLink) {
    this.gateway = gateway;
    gateway.onStreamSignal((message) => this.onSignal(message));
  }

  /** Starts viewing `targetDeviceId`; the caller wires the viewer window to the returned host. */
  openViewer(targetDeviceId: string): { host: HostHandle; sessionId: string } {
    if (!this.gateway) throw new Error('Device Gateway is not connected');
    const session = this.create(randomUUID(), 'viewer', targetDeviceId);
    this.gateway.sendStreamSignal({ kind: 'open', sessionId: session.id, targetDeviceId });
    return { host: session.host, sessionId: session.id };
  }

  /** Ends one session from this side, telling the peer. */
  close(sessionId: string, reason = 'closed') {
    const session = this.sessions.get(sessionId);
    if (session) this.end(session, reason, true);
  }

  stopAll(reason: string) {
    for (const session of [...this.sessions.values()]) this.end(session, reason, true);
  }

  private create(id: string, role: Session['role'], peer: string): Session {
    const session: Session = {
      host: this.deps.createHost(),
      id,
      peer,
      pending: [],
      role,
      started: false,
    };
    session.host.onEvent((event) => this.onHostEvent(session, event));
    this.sessions.set(id, session);
    return session;
  }

  private start(session: Session, iceServers: StreamIceServer[]) {
    session.host.send({ iceServers, role: session.role, type: 'start' });
    session.started = true;
    for (const message of session.pending.splice(0)) session.host.send({ message, type: 'signal' });
  }

  private onSignal(message: StreamSignalDeliveryMessage) {
    if (message.kind === 'open') {
      // A viewer reopening (after a reload or reconnect) replaces its previous session.
      for (const session of this.sessions.values()) {
        if (session.role === 'publisher' && session.peer === message.fromDeviceId)
          this.end(session, 'replaced', false);
      }
      if (this.deps.onPublishRequest?.(message.fromDeviceId) === false) {
        this.gateway?.sendStreamSignal({
          kind: 'reject',
          payload: { reason: 'declined' },
          sessionId: message.sessionId,
          targetDeviceId: message.fromDeviceId,
        });
        return;
      }
      this.start(
        this.create(message.sessionId, 'publisher', message.fromDeviceId),
        message.iceServers ?? [],
      );
      return;
    }

    const session = this.sessions.get(message.sessionId);
    if (!session || session.peer !== message.fromDeviceId) return;
    switch (message.kind) {
      case 'ice_servers': {
        if (session.role === 'viewer' && !session.started)
          this.start(session, message.iceServers ?? []);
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
        if (session.started) session.host.send({ message: signal, type: 'signal' });
        else session.pending.push(signal);
      }
    }
  }

  private onHostEvent(session: Session, event: HostEvent) {
    if (!this.sessions.has(session.id)) return;
    if (event.type === 'signal') {
      this.gateway?.sendStreamSignal({
        ...toStreamSignal(event.message),
        sessionId: session.id,
        targetDeviceId: session.peer,
      });
      return;
    }
    if (event.type === 'exited') {
      this.end(session, 'host_exited', true);
      return;
    }
    clearTimeout(session.disconnectTimer);
    session.disconnectTimer = undefined;
    if (event.state === 'disconnected') {
      session.disconnectTimer = setTimeout(
        () => this.end(session, 'connection_lost', true),
        DISCONNECT_GRACE_MS,
      );
    } else if (event.state === 'failed') {
      this.end(session, 'connection_failed', true);
    }
  }

  private end(session: Session, reason: string, notifyPeer: boolean) {
    if (!this.sessions.delete(session.id)) return;
    clearTimeout(session.disconnectTimer);
    if (notifyPeer)
      this.gateway?.sendStreamSignal({
        kind: 'close',
        sessionId: session.id,
        targetDeviceId: session.peer,
      });
    session.host.send({ reason, type: 'stop' });
    this.deps.onEnded?.(session.id, reason);
  }
}
