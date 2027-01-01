import type { StreamIdentity, StreamIdentityFields } from '@lobechat/electron-client-ipc/streaming';

import type {
  ConsentChoice,
  ConsentIdentity,
  DesktopConsentResult,
} from '../consent/desktopConsent';
import type { PublishingSessionInfo } from '../consent/publishingPresence';
import type { UnattendedViewer } from '../consent/unattendedViewers';
import type { PeerIdentityRecord } from '../identity/peerIdentities';
import type { JsonLink } from './jsonSocket';
import {
  type AppToHelper,
  CONSENT_PANEL_FEATURE,
  type ConsentPanelContent,
  HELPER_FEATURES,
  type HelperGatewayConfig,
  type HelperPermission,
  type HelperToApp,
  NATIVE_HELPER_PROTOCOL,
  parseHelperMessage,
  REMOTE_PAIR_FEATURE,
} from './protocol';

type HelperLink = JsonLink<HelperToApp, AppToHelper>;

export interface NativeHelperSupervisorDeps {
  /** What the helper must report to count as this app's: the bundle it was started from. */
  appVersion: string;
  authorize: (
    viewerDeviceId: string,
    viewerName: string,
    credential: string | undefined,
    identity: ConsentIdentity,
    /** Tells the helper the person here compares digits, so the viewer shows its own. */
    onCode: () => void,
    /** The helper cancelled the request (its session ended) or went away: close the dialog. */
    ended: AbortSignal,
  ) => Promise<DesktopConsentResult>;
  /**
   * May the viewer pair, allowed from now on without streaming now (see consent/pairConsent)?
   * Absent: a helper asking is refused.
   */
  authorizePair?: (
    viewerDeviceId: string,
    viewerName: string,
    identity: ConsentIdentity,
    onCode: () => void,
    ended: AbortSignal,
  ) => Promise<DesktopConsentResult>;
  /** May the viewer stream this Mac's Simulators? Absent: a helper asking is refused. */
  authorizeSimulator?: (
    viewerDeviceId: string,
    viewerName: string,
    identity: ConsentIdentity,
    onCode: () => void,
    ended: AbortSignal,
  ) => Promise<{ granted: boolean }>;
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
  /** LobeHub Remote's pair sheet was cancelled (the session it named). */
  onPairCancel?: (sessionId: string) => void;
  /** LobeHub Remote asks to pair this device with another computer. */
  onPairStart?: (deviceId: string) => void;
  /**
   * The helper met a device's identity key for the first time and pinned it; `verified: 'code'`:
   * its viewer trusted a Mac's changed key again after the digits were compared, replacing the old.
   */
  onPeerIdentity?: (deviceId: string, publicKey: string, verified?: 'code') => void;
  onPermissionNeeded: (permission: HelperPermission) => void;
  onPublishing: (sessions: PublishingSessionInfo[]) => void;
  /** Ready or not, detached, or found speaking another protocol. */
  onStateChange?: () => void;
  /** Another Mac allowed this device from now on: keep the credential it issued. */
  onViewerCredential: (deviceId: string, credential: string) => void;
  /** How long to wait between connection attempts. */
  retryDelayMs?: number;
  /**
   * Signs the fields of one end of a helper's stream session with this device's identity;
   * undefined when there is none. Absent: the helper is not told this app signs for it.
   */
  signStreamIdentity?: (fields: StreamIdentityFields) => StreamIdentity | undefined;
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
  /** Consent requests still open, by request id: cancelling one closes its dialog. */
  private readonly consents = new Map<number, AbortController>();
  /** Consent panels the helper shows, by request id: each settles with what was pressed. */
  private readonly panels = new Map<number, (choice: ConsentChoice | undefined) => void>();
  private nextPanelId = 1;
  /** What the attached helper said it does, in its welcome. */
  private helperFeatures: readonly string[] = [];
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
  private peerIdentities?: Record<string, PeerIdentityRecord>;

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

  /** The pinned keys of the other devices, for the helper to check descriptions with. */
  setPeerIdentities(identities: Record<string, PeerIdentityRecord>) {
    this.peerIdentities = identities;
    this.link?.send({ identities, type: 'peer-identities' });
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
  openViewer(params: {
    deviceId: string;
    name: string;
    relayOnly?: boolean;
    retrust?: boolean;
    udid?: string;
  }) {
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

  /**
   * Shows LobeHub's consent panel, drawn natively by the helper; settles with what was pressed, or
   * nothing when it was closed or the helper went away. Aborting `signal` closes it. Undefined when
   * no attached helper draws it: the caller shows its own window.
   */
  showConsentPanel(
    content: ConsentPanelContent,
    signal: AbortSignal,
  ): Promise<ConsentChoice | undefined> | undefined {
    const link = this.link;
    if (!link || this.incompatible || !this.helperFeatures.includes(CONSENT_PANEL_FEATURE))
      return undefined;
    const requestId = this.nextPanelId++;
    return new Promise((resolve) => {
      const onAbort = () => {
        if (!this.panels.has(requestId)) return;
        link.send({ requestId, type: 'consent-dismiss' });
        finish(undefined);
      };
      const finish = (choice: ConsentChoice | undefined) => {
        if (!this.panels.delete(requestId)) return;
        signal.removeEventListener('abort', onAbort);
        resolve(choice);
      };
      this.panels.set(requestId, finish);
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort);
      link.send({ content, requestId, type: 'consent-show' });
    });
  }

  /** How a pairing of this device goes, for LobeHub Remote's pair sheet; only a helper that shows it hears. */
  pairStateChanged(state: Omit<Extract<AppToHelper, { type: 'pair-state' }>, 'type'>) {
    if (!this.link || this.incompatible || !this.helperFeatures.includes(REMOTE_PAIR_FEATURE))
      return;
    this.link.send({ ...state, type: 'pair-state' });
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
      ...(this.deps.signStreamIdentity && { features: [...HELPER_FEATURES] }),
      ...(locale ? { locale } : {}),
      protocol: NATIVE_HELPER_PROTOCOL,
      type: 'hello',
    });
    if (this.config) link.send({ config: this.config, type: 'gateway' });
    if (this.viewers) link.send({ type: 'viewers', viewers: this.viewers });
    if (this.peerIdentities) {
      link.send({ identities: this.peerIdentities, type: 'peer-identities' });
    }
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
        this.helperFeatures = message.features ?? [];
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
        const { requestId } = message;
        const identity = message.identity ?? { status: 'unsigned' as const };
        const ended = new AbortController();
        this.consents.set(requestId, ended);
        const showCode = () =>
          link.send({ requestId, state: 'confirm-code', type: 'consent-progress' });
        const asking: Promise<DesktopConsentResult> =
          message.scope === 'pair'
            ? (this.deps.authorizePair?.(
                message.viewerDeviceId,
                message.viewerName,
                identity,
                showCode,
                ended.signal,
              ) ?? Promise.resolve({ granted: false }))
            : message.scope === 'simulator'
              ? (this.deps.authorizeSimulator?.(
                  message.viewerDeviceId,
                  message.viewerName,
                  identity,
                  () => link.send({ requestId, state: 'confirm-code', type: 'consent-progress' }),
                  ended.signal,
                ) ?? Promise.resolve({ granted: false }))
              : this.deps.authorize(
                  message.viewerDeviceId,
                  message.viewerName,
                  message.credential,
                  identity,
                  () => link.send({ requestId, state: 'confirm-code', type: 'consent-progress' }),
                  ended.signal,
                );
        void asking
          .catch(() => ({ granted: false }) as DesktopConsentResult)
          .then((result) => {
            this.consents.delete(requestId);
            if (!ended.signal.aborted) link.send({ ...result, requestId, type: 'consent-result' });
          });
        return;
      }
      case 'consent-cancel': {
        this.consents.get(message.requestId)?.abort();
        this.consents.delete(message.requestId);
        return;
      }
      case 'consent-answer': {
        this.panels.get(message.requestId)?.(message.choice);
        return;
      }
      case 'pair-start': {
        this.deps.onPairStart?.(message.deviceId);
        return;
      }
      case 'pair-cancel': {
        this.deps.onPairCancel?.(message.sessionId);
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
        return;
      }
      case 'sign-request': {
        link.send({
          ...this.sign(message.fields),
          requestId: message.requestId,
          type: 'sign-result',
        });
        return;
      }
      case 'peer-identity': {
        this.deps.onPeerIdentity?.(message.deviceId, message.publicKey, message.verified);
      }
    }
  }

  /**
   * Signs as the device the helper's gateway connection is: the one this app gave it. Only the
   * structured fields come from the helper; the message is built here.
   */
  private sign(fields: Extract<HelperToApp, { type: 'sign-request' }>['fields']) {
    const ownDeviceId = this.config?.deviceId;
    if (!ownDeviceId) return { error: 'signed_out' as const };
    let identity: StreamIdentity | undefined;
    try {
      identity = this.deps.signStreamIdentity?.({ ...fields, ownDeviceId });
    } catch (error) {
      this.deps.log(`cannot sign a stream session: ${(error as Error).message}`);
    }
    return identity ? { identity } : { error: 'no_identity' as const };
  }

  private detach(link: HelperLink) {
    if (link !== this.link) return;
    this.link = undefined;
    // Nobody is left to hear an answer, and the sessions they were for are gone with the helper.
    for (const ended of this.consents.values()) ended.abort();
    this.consents.clear();
    for (const finish of this.panels.values()) finish(undefined);
    this.helperFeatures = [];
    this.ready = false;
    this.deps.onPublishing([]);
    this.deps.onStateChange?.();
    if (!this.quitting) this.retry();
  }
}
