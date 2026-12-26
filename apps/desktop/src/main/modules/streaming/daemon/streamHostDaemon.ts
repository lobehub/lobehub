import type { DesktopConsentResult } from '../consent/desktopConsent';
import type { PublishingSessionInfo } from '../consent/publishingPresence';
import { type UnattendedViewer, UnattendedViewers } from '../consent/unattendedViewers';
import {
  type GatewayLink,
  type HostHandle,
  StreamingSessionManager,
} from '../sessions/sessionManager';
import type { JsonLink } from './jsonSocket';
import {
  type AppToDaemon,
  type DaemonGatewayConfig,
  type DaemonToApp,
  STREAM_DAEMON_PROTOCOL,
} from './protocol';

/** How long the daemon keeps its sessions without an app before it gives up and exits. */
export const ORPHAN_TIMEOUT_MS = 120_000;

/** How long the app may take to answer a consent request (its own dialog times out at 30 s). */
export const APP_CONSENT_TIMEOUT_MS = 35_000;

/** The daemon's own Device Gateway connection. */
export interface DaemonGateway extends GatewayLink {
  close: () => void;
  onReadyChange: (listener: (ready: boolean) => void) => void;
  updateToken: (token: string) => void;
}

export interface StreamHostDaemonDeps {
  createGateway: (config: DaemonGatewayConfig) => DaemonGateway;
  createHost: () => HostHandle;
  exit: (code: number) => void;
  log: (message: string) => void;
  /** Keeps the display awake while someone watches (the app's power blocker is gone with it). */
  power: { start: () => () => void };
  version: string;
}

type AppLink = JsonLink<AppToDaemon, DaemonToApp>;

const sameIdentity = (a: DaemonGatewayConfig, b: DaemonGatewayConfig) =>
  a.deviceId === b.deviceId &&
  a.gatewayUrl === b.gatewayUrl &&
  a.serverUrl === b.serverUrl &&
  a.userId === b.userId;

/**
 * The stream host daemon: publishes this Mac's screen over its own gateway connection
 * (`stream-host` channel) so a session outlives the app restarting for an update. The app attaches
 * over a local socket to answer consent, show the streaming indicator and hand over sign-in; while
 * it is away only viewers holding an unattended credential get in, and after
 * `ORPHAN_TIMEOUT_MS` without it the daemon ends everything and exits.
 */
export class StreamHostDaemon {
  private app?: AppLink;
  private config?: DaemonGatewayConfig;
  private consentRequests = 0;
  private gateway?: DaemonGateway;
  private gatewayReady = false;
  private orphanTimer?: NodeJS.Timeout;
  private readonly pendingConsent = new Map<number, (result: DesktopConsentResult) => void>();
  private publishing: PublishingSessionInfo[] = [];
  private releasePower?: () => void;
  private retiring = false;
  private readonly sessions: StreamingSessionManager;
  private stopped = false;
  private viewers: Record<string, UnattendedViewer> = {};
  private readonly unattended = new UnattendedViewers({
    read: () => this.viewers,
    // The app issues credentials; the daemon only checks them.
    write: () => {
      throw new Error('the stream host daemon cannot issue unattended credentials');
    },
  });

  constructor(private readonly deps: StreamHostDaemonDeps) {
    this.sessions = new StreamingSessionManager({
      authorizeDesktop: (viewerDeviceId, viewerName, credential) =>
        this.authorize(viewerDeviceId, viewerName, credential),
      createHost: deps.createHost,
      log: deps.log,
      onEnded: (sessionId, reason) => {
        deps.log(`stream session ${sessionId} ended: ${reason}`);
        this.exitIfRetiredAndIdle();
      },
      onLocalNetworkDenied: (role) => {
        if (role === 'publisher') this.app?.send({ type: 'local-network-denied' });
      },
      onPublishingChanged: (sessions) => this.publishingChanged(sessions),
    });
    // Started without an app that ever attaches (it crashed right after spawning us): do not linger.
    this.startOrphanTimer();
  }

  attachApp(link: AppLink) {
    link.onMessage((message) => this.onAppMessage(link, message));
    link.onClose(() => this.detachApp(link));
  }

  private onAppMessage(link: AppLink, message: AppToDaemon) {
    if (message.type === 'hello') {
      link.send({
        daemonVersion: this.deps.version,
        pid: process.pid,
        protocol: STREAM_DAEMON_PROTOCOL,
        type: 'welcome',
      });
      if (message.protocol !== STREAM_DAEMON_PROTOCOL) {
        // Unreadable to each other: let the app start a daemon that speaks its protocol.
        this.deps.log(`app protocol ${message.protocol} ≠ ${STREAM_DAEMON_PROTOCOL}, retiring`);
        link.close();
        this.retire();
        return;
      }
      if (this.app && this.app !== link) this.app.close();
      this.app = link;
      clearTimeout(this.orphanTimer);
      this.orphanTimer = undefined;
      link.send({ ready: this.gatewayReady, type: 'gateway-status' });
      link.send({ sessions: this.publishing, type: 'publishing' });
      return;
    }
    if (link !== this.app) return;
    switch (message.type) {
      case 'gateway': {
        this.setGateway(message.config);
        return;
      }
      case 'viewers': {
        this.viewers = message.viewers;
        return;
      }
      case 'consent-result': {
        this.pendingConsent.get(message.requestId)?.({
          credential: message.credential,
          granted: message.granted,
        });
        this.pendingConsent.delete(message.requestId);
        return;
      }
      case 'end-session': {
        this.sessions.close(message.sessionId, 'disconnected_on_host');
        return;
      }
      case 'keep': {
        this.deps.log('app restarting, keeping the sessions');
        return;
      }
      case 'stop': {
        this.stop('host_app_quit');
        return;
      }
      case 'retire': {
        this.retire();
      }
    }
  }

  private detachApp(link: AppLink) {
    if (link !== this.app) return;
    this.app = undefined;
    for (const resolve of this.pendingConsent.values()) resolve({ granted: false });
    this.pendingConsent.clear();
    if (!this.stopped) this.startOrphanTimer();
  }

  private startOrphanTimer() {
    clearTimeout(this.orphanTimer);
    this.orphanTimer = setTimeout(() => {
      this.deps.log('no app for too long, exiting');
      this.stop('host_app_gone');
    }, ORPHAN_TIMEOUT_MS);
  }

  private setGateway(config: DaemonGatewayConfig | undefined) {
    if (!config) {
      this.config = undefined;
      this.sessions.stopAll('signed_out');
      this.closeGateway();
      return;
    }
    const previous = this.config;
    this.config = config;
    if (this.gateway && previous && sameIdentity(previous, config)) {
      if (previous.token !== config.token) this.gateway.updateToken(config.token);
      return;
    }
    this.sessions.stopAll('signed_out');
    this.closeGateway();
    const gateway = this.deps.createGateway(config);
    this.gateway = gateway;
    gateway.onReadyChange((ready) => {
      if (this.gateway !== gateway) return;
      this.gatewayReady = ready;
      this.app?.send({ ready, type: 'gateway-status' });
    });
    this.sessions.attachGateway(gateway);
  }

  private closeGateway() {
    this.gateway?.close();
    this.gateway = undefined;
    if (this.gatewayReady) {
      this.gatewayReady = false;
      this.app?.send({ ready: false, type: 'gateway-status' });
    }
  }

  private authorize(
    viewerDeviceId: string,
    viewerName: string,
    credential: string | undefined,
  ): Promise<DesktopConsentResult> {
    const app = this.app;
    if (!app) {
      // Nobody at this Mac can be asked: only a viewer allowed earlier gets in.
      return Promise.resolve({ granted: this.unattended.verify(viewerDeviceId, credential) });
    }
    const requestId = ++this.consentRequests;
    const { promise, resolve } = Promise.withResolvers<DesktopConsentResult>();
    const timer = setTimeout(() => {
      this.pendingConsent.delete(requestId);
      resolve({ granted: false });
    }, APP_CONSENT_TIMEOUT_MS);
    this.pendingConsent.set(requestId, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    app.send({ credential, requestId, type: 'consent-request', viewerDeviceId, viewerName });
    return promise;
  }

  private publishingChanged(sessions: PublishingSessionInfo[]) {
    this.publishing = sessions;
    this.app?.send({ sessions, type: 'publishing' });
    if (sessions.length > 0 && !this.releasePower) this.releasePower = this.deps.power.start();
    if (sessions.length === 0 && this.releasePower) {
      this.releasePower();
      this.releasePower = undefined;
    }
  }

  private retire() {
    this.retiring = true;
    this.exitIfRetiredAndIdle();
  }

  private exitIfRetiredAndIdle() {
    if (this.retiring && this.sessions.size === 0) this.stop('retired');
  }

  private stop(reason: string) {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.orphanTimer);
    this.sessions.stopAll(reason);
    this.releasePower?.();
    this.releasePower = undefined;
    this.closeGateway();
    this.app?.close();
    this.deps.exit(0);
  }
}
