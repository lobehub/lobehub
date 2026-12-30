import type { DesktopConsentResult } from '../consent/desktopConsent';
import type { PublishingSessionInfo } from '../consent/publishingPresence';
import type { UnattendedViewer } from '../consent/unattendedViewers';
import type { JsonLink } from './jsonSocket';
import {
  type AppToHelper,
  type HelperGatewayConfig,
  type HelperPermission,
  type HelperToApp,
  NATIVE_HELPER_PROTOCOL,
  parseHelperMessage,
} from './protocol';

type HelperLink = JsonLink<HelperToApp, AppToHelper>;

export interface NativeHelperSupervisorDeps {
  /** What the helper must report to count as this app's: the bundle it was started from. */
  appVersion: string;
  authorize: (
    viewerDeviceId: string,
    viewerName: string,
    credential: string | undefined,
  ) => Promise<DesktopConsentResult>;
  /**
   * Whether a helper of another version is retired. The Windows service keeps its publisher up to
   * date itself (from this app's folder), so there the app takes whichever runs.
   */
  checkHelperVersion?: boolean;
  connect: () => Promise<HelperLink | undefined>;
  /** The app's language, sent with the hello. */
  locale?: () => string | undefined;
  log: (message: string) => void;
  onLocalNetworkDenied: () => void;
  onPermissionNeeded: (permission: HelperPermission) => void;
  onPublishing: (sessions: PublishingSessionInfo[]) => void;
  /** Ready or not, detached, or found speaking another protocol. */
  onStateChange?: () => void;
  /** Another Mac allowed this device from now on: keep the credential it issued. */
  onViewerCredential: (deviceId: string, credential: string) => void;
  /** How long to wait between connection attempts. */
  retryDelayMs?: number;
  spawn: () => void;
  /** How long a spawned helper may take to listen before it is spawned again. */
  spawnTimeoutMs?: number;
}

/**
 * The app's side of the native streaming helper: finds the running helper or starts one, keeps it fed
 * with the sign-in and the unattended viewers, answers its consent requests, mirrors its sessions
 * into the streaming indicator, and tells it on quit whether the app is coming back. A helper
 * started from other code is asked to retire; it exits once idle and the next one is current.
 */
export class NativeHelperSupervisor {
  private config?: HelperGatewayConfig;
  private link?: HelperLink;
  private quitting = false;
  /** The last helper that answered spoke another protocol (it retired). */
  private otherProtocol = false;
  /** The helper this app starts speaks another protocol: streaming stays on Electron. */
  private incompatible = false;
  private ready = false;
  private retryTimer?: NodeJS.Timeout;
  private spawnedAt?: number;
  private started = false;
  private viewers?: Record<string, UnattendedViewer>;
  private viewerCredentials?: Record<string, string>;

  constructor(private readonly deps: NativeHelperSupervisorDeps) {}

  /** Whether a helper is connected (it shows other Macs in its viewer apps). */
  get isAttached() {
    return this.link !== undefined && !this.incompatible;
  }

  /** Whether stream opens currently reach the helper. */
  get isReady() {
    return this.ready;
  }

  /** The last helper that answered spoke another protocol than this app. */
  get speaksOtherProtocol() {
    return this.otherProtocol;
  }

  start() {
    if (this.started) return;
    this.started = true;
    void this.attempt();
  }

  setGateway(config: HelperGatewayConfig | undefined) {
    this.config = config;
    this.link?.send({ config, type: 'gateway' });
  }

  setViewers(viewers: Record<string, UnattendedViewer>) {
    this.viewers = viewers;
    this.link?.send({ type: 'viewers', viewers });
  }

  /** What other Macs issued this device: the helper's viewer apps get in on them unattended. */
  setViewerCredentials(credentials: Record<string, string>) {
    this.viewerCredentials = credentials;
    this.link?.send({ credentials, type: 'viewer-credentials' });
  }

  endSession(sessionId: string) {
    this.link?.send({ sessionId, type: 'end-session' });
  }

  /** Asks the helper to open the viewer app of another Mac; false while there is no helper to ask. */
  openViewer(params: { deviceId: string; name: string; relayOnly?: boolean; udid?: string }) {
    if (!this.link) return false;
    this.link.send({ ...params, type: 'open-viewer' });
    return true;
  }

  /** Shows the helper's permissions window in `locale`; false while there is no helper to ask. */
  showPermissions(locale?: string) {
    if (!this.link) return false;
    this.link.send({ locale, type: 'show-permissions' });
    return true;
  }

  /** On quit: `restarting` keeps the helper's sessions for the app that comes back. */
  prepareQuit(restarting: boolean) {
    if (this.quitting) return;
    this.quitting = true;
    clearTimeout(this.retryTimer);
    if (this.link) {
      this.link.send({ type: restarting ? 'keep' : 'stop' });
      return;
    }
    // Not attached (yet): a helper left by the previous app would stream on without the user.
    if (restarting) return;
    void this.deps.connect().then((link) => {
      link?.send({ type: 'stop' });
      link?.close();
    });
  }

  private async attempt() {
    if (this.quitting || this.link || this.incompatible) return;
    const link = await this.deps.connect();
    if (this.quitting) {
      link?.close();
      return;
    }
    if (link) {
      this.attach(link);
      return;
    }
    const timeout = this.deps.spawnTimeoutMs ?? 5000;
    if (this.spawnedAt === undefined || Date.now() - this.spawnedAt > timeout) {
      this.deps.log('no native streaming helper listening, starting one');
      this.spawnedAt = Date.now();
      this.deps.spawn();
    }
    this.retry();
  }

  private retry() {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.attempt(), this.deps.retryDelayMs ?? 250);
  }

  private attach(link: HelperLink) {
    this.link = link;
    this.spawnedAt = undefined;
    link.onMessage((raw) => {
      const message = parseHelperMessage(raw);
      if (message) this.onMessage(link, message);
    });
    link.onClose(() => this.detach(link));
    const locale = this.deps.locale?.();
    link.send({
      appVersion: this.deps.appVersion,
      ...(locale ? { locale } : {}),
      protocol: NATIVE_HELPER_PROTOCOL,
      type: 'hello',
    });
    if (this.config) link.send({ config: this.config, type: 'gateway' });
    if (this.viewers) link.send({ type: 'viewers', viewers: this.viewers });
    if (this.viewerCredentials) {
      link.send({ credentials: this.viewerCredentials, type: 'viewer-credentials' });
    }
  }

  private onMessage(link: HelperLink, message: HelperToApp) {
    switch (message.type) {
      case 'welcome': {
        if (message.protocol !== NATIVE_HELPER_PROTOCOL && this.deps.checkHelperVersion === false) {
          // The Windows service's publisher: the service swaps in the one this app brought once
          // nobody watches (or this app is the older one). Hang up and ask again later.
          if (!this.otherProtocol) {
            this.deps.log(
              `remote control publisher speaks protocol ${message.protocol}, this app ${NATIVE_HELPER_PROTOCOL}: waiting for one that matches`,
            );
          }
          this.otherProtocol = true;
          this.deps.onStateChange?.();
          link.close();
          return;
        }
        if (message.protocol !== NATIVE_HELPER_PROTOCOL) {
          // It retires and hangs up. The first may be one left from before an update; when the
          // one this app starts speaks another protocol too (a core update changed it without a
          // new app), starting it again would loop: the Electron streaming carries on alone.
          if (this.otherProtocol) {
            this.incompatible = true;
            this.deps.log(
              `native streaming helper speaks protocol ${message.protocol}, this app ${NATIVE_HELPER_PROTOCOL}: not using it`,
            );
          }
          this.otherProtocol = true;
          return;
        }
        if (this.otherProtocol) {
          this.otherProtocol = false;
          this.deps.onStateChange?.();
        }
        if (
          this.deps.checkHelperVersion !== false &&
          message.helperVersion !== this.deps.appVersion
        ) {
          this.deps.log(
            `native streaming helper ${message.helperVersion} is outdated, retiring it`,
          );
          link.send({ type: 'retire' });
        }
        return;
      }
      case 'gateway-status': {
        if (this.ready === message.ready) return;
        this.ready = message.ready;
        this.deps.onStateChange?.();
        return;
      }
      case 'consent-request': {
        void this.deps
          .authorize(message.viewerDeviceId, message.viewerName, message.credential)
          .catch(() => ({ granted: false }) as DesktopConsentResult)
          .then((result) =>
            link.send({ ...result, requestId: message.requestId, type: 'consent-result' }),
          );
        return;
      }
      case 'publishing': {
        this.deps.onPublishing(message.sessions);
        return;
      }
      case 'permission-needed': {
        this.deps.onPermissionNeeded(message.permission);
        return;
      }
      case 'local-network-denied': {
        this.deps.onLocalNetworkDenied();
        return;
      }
      case 'viewer-credential': {
        this.deps.onViewerCredential(message.deviceId, message.credential);
      }
    }
  }

  private detach(link: HelperLink) {
    if (link !== this.link) return;
    this.link = undefined;
    this.ready = false;
    this.deps.onPublishing([]);
    this.deps.onStateChange?.();
    if (!this.quitting) this.retry();
  }
}
