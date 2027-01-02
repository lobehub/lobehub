import { app, powerMonitor, safeStorage } from 'electron';

import { ProxyUrlBuilder } from '@/modules/networkProxy/urlBuilder';
import { streamingAvailable } from '@/modules/streaming/availability';
import { openLoopbackViewer } from '@/modules/streaming/host/loopbackViewer';
import {
  createNativeStreaming,
  nativeStreamEnabled,
  type NativeStreaming,
} from '@/modules/streaming/native/nativeStreaming';
import { isAppRestarting } from '@/modules/streaming/native/quitIntent';
import { type RemoteControlAccount } from '@/modules/streaming/native/remoteControlCondition';
import {
  createRemoteControlHost,
  type RemoteControlHost,
  type RemoteControlIssue,
} from '@/modules/streaming/native/remoteControlHost';
import {
  createWindowsRemoteControl,
  type WindowsRemoteControl,
} from '@/modules/streaming/native/remoteControlLink';
import {
  type RemoteControlServiceState,
  remoteControlServiceState,
} from '@/modules/streaming/native/remoteControlService';
import {
  createRemoteControlSetup,
  type EnableResult,
  remoteControlDir,
  type RemoteControlSetup,
  remoteControlShipped,
} from '@/modules/streaming/native/remoteControlSetup';
import {
  bundledRemoteApp,
  openNativeViewer,
  prepareHelperLog,
  spawnNativeHelper,
} from '@/modules/streaming/native/spawnHelper';
import { StreamingRuntime } from '@/modules/streaming/sessions';
import { openLocalNetworkSettings } from '@/modules/streaming/sessions/localNetworkRecovery';
import { fitViewerWindow } from '@/modules/streaming/sessions/viewerWindow';
import { readFoldableModel } from '@/modules/streaming/sources/foldableModel';
import GatewayConnectionService from '@/services/gatewayConnectionSrv';
import { setStreamingOffered } from '@/services/gatewayDeviceRegistration';
import { setStreamingServer } from '@/services/gatewayDeviceSessions';
import { getIpcContext } from '@/utils/ipc';
import { createLogger } from '@/utils/logger';
import { relaunchApp } from '@/utils/relaunchApp';
import { resolveUILocale } from '@/utils/system-language';

import { ControllerModule, IpcMethod } from './index';

const logger = createLogger('controllers:streaming');

export default class StreamingCtr extends ControllerModule {
  static override readonly groupName = 'streaming';

  private runtime?: StreamingRuntime;
  private native?: NativeStreaming;
  private remoteControl?: WindowsRemoteControl;
  private remoteControlSetup?: RemoteControlSetup;
  private remoteControlHost?: RemoteControlHost;
  private publishersStarted = false;

  private get streaming() {
    this.runtime ??= new StreamingRuntime(this.app);
    return this.runtime;
  }

  /**
   * Development measurement entry: `LOBE_STREAM_LOOPBACK_UDID=<booted udid>` opens the loopback
   * viewer at startup, `LOBE_STREAM_PROBE=1` makes it tap repeatedly and log touch→picture latency.
   */
  afterAppReady() {
    if (this.available) this.startPublishers();
    // The device row claims streaming only for a server that offers it.
    setStreamingOffered(() => this.available);
    // Before GatewayConnectionCtr connects (afterFirstFrame), so the first auth declares streaming.
    // Each personal connection is served for the server it signed in to: none on a self-hosted one,
    // so its device neither declares streaming nor hands the helpers its sign-in.
    setStreamingServer((client) => {
      if (!this.available) return;
      this.startPublishers();
      this.streaming.serve(client, () =>
        this.app.getService(GatewayConnectionService)?.getStatus(),
      );
    });

    const udid = process.env.LOBE_STREAM_LOOPBACK_UDID;
    if (app.isPackaged || !udid || !this.available) return;
    void this.openLoopbackViewer({ probe: process.env.LOBE_STREAM_PROBE === '1', udid });
  }

  /** Whether the signed-in server offers remote view (LobeHub Cloud, not a self-hosted server). */
  private get available() {
    return streamingAvailable(this.app.storeManager.get('dataSyncConfig'));
  }

  private assertAvailable() {
    if (!this.available) throw new Error('Remote view is only available on LobeHub Cloud');
  }

  /** The Mac helper and the Windows remote control service, once per run, for a Cloud sign-in. */
  private startPublishers() {
    if (this.publishersStarted) return;
    this.publishersStarted = true;
    if (nativeStreamEnabled()) this.startNativeHelper();
    if (process.platform === 'win32' && remoteControlShipped(process.resourcesPath))
      this.startWindowsRemoteControl();
  }

  /**
   * The native streaming helper (apps/stream-mac) beside the app: it publishes this Mac's desktop
   * over its own gateway connection, keeps its sessions across an update or relaunch, and stops
   * with the app when the user quits.
   */
  private startNativeHelper() {
    const native = createNativeStreaming({
      appVersion: app.getVersion(),
      authorize: this.streaming.authorizeDesktop,
      authorizePair: this.streaming.authorizePair,
      authorizeSimulator: this.streaming.authorizeSimulator,
      log: (message) => logger.info(message),
      onLocalNetworkDenied: () => this.streaming.notifyLocalNetworkDenied(),
      // LobeHub Remote's pair sheet; its progress comes back through the pairing's broadcast.
      onPairCancel: (sessionId) => this.streaming.pairing.cancel(sessionId),
      onPairStart: (deviceId) => {
        try {
          this.streaming.pairing.pairWith(deviceId);
        } catch (error) {
          logger.warn(`pairing from LobeHub Remote failed to start: ${(error as Error).message}`);
          this.native?.pairStateChanged({
            deviceId,
            reason: 'not_started',
            sessionId: `failed:${deviceId}`,
            stage: 'failed',
          });
        }
      },
      onPeerIdentity: (deviceId, publicKey, verified) =>
        this.streaming.pinPeerFromHelper(deviceId, publicKey, verified),
      // The helper picks up a new grant in a new helper process: LobeHub need not restart.
      // Local Network has no guide: macOS lists LobeHub there already, so its pane is enough.
      onPermissionNeeded: (permission) =>
        void (permission === 'localNetwork'
          ? openLocalNetworkSettings()
          : this.streaming.guidePermission(permission, { relaunch: false })),
      onPublishing: (sessions) => this.streaming.setNativePublishing(sessions),
      openApp: (args) => openNativeViewer(args, (message) => logger.warn(message)),
      resourcesPath: process.resourcesPath,
      spawn: (binary, options) => {
        let logFile: string | undefined;
        try {
          logFile = prepareHelperLog(app.getPath('logs'));
        } catch (error) {
          logger.warn(`native streaming helper log unavailable: ${(error as Error).message}`);
        }
        logger.info(`native streaming helper logs to ${logFile ?? 'nowhere'}`);
        return spawnNativeHelper(binary, { ...options, logFile }, (message) =>
          logger.warn(message),
        );
      },
      peerIdentities: () => this.streaming.peerIdentities.records(),
      saveViewerCredential: (deviceId, credential) =>
        this.streaming.saveViewerCredential(deviceId, credential),
      signStreamIdentity: this.streaming.signStreamIdentity,
      userDataDir: app.getPath('userData'),
      viewerCredentials: () => this.streaming.allViewerCredentials(),
      viewers: () => this.streaming.unattendedViewers.records(),
    });
    this.native = native;
    this.streaming.attachNative(native);
    native.supervisor.start();
    app.on('before-quit', () => native.supervisor.prepareQuit(isAppRestarting()));
  }

  /**
   * The Windows remote control service (built from LobeHub Cloud; a package without it offers no
   * remote control), when the user turned it on: its
   * publisher streams this PC over a gateway connection of its own. The app proves its pipe, then
   * hands it the sign-in and the unattended viewers and answers its consent requests.
   */
  private startWindowsRemoteControl() {
    const store = this.app.storeManager;
    const remote = createWindowsRemoteControl({
      appVersion: app.getVersion(),
      authorize: this.streaming.authorizeDesktop,
      authorizePair: this.streaming.authorizePair,
      locale: () => resolveUILocale(store.get('locale', 'auto') as string),
      log: (message) => logger.info(message),
      onPeerIdentity: (deviceId, publicKey) =>
        this.streaming.pinPeerFromHelper(deviceId, publicKey),
      onPublishing: (sessions) => this.streaming.setNativePublishing(sessions),
      onStateChange: () => this.remoteControlHost?.changed(),
      peerIdentities: () => this.streaming.peerIdentities.records(),
      proxy: () => {
        // What the app's own gateway connection goes through (Settings › Network proxy).
        const proxy = store.get('networkProxy');
        return proxy?.enableProxy && proxy.proxyServer && proxy.proxyPort
          ? ProxyUrlBuilder.build(proxy)
          : undefined;
      },
      secret: () => this.remoteControlSecret(),
      signStreamIdentity: this.streaming.signStreamIdentity,
      viewers: () => this.streaming.unattendedViewers.records(),
    });
    this.streaming.attachNative(remote);
    this.remoteControl = remote;
    const pinned = () => store.get('remoteControlAccount') as RemoteControlAccount | undefined;
    const host = createRemoteControlHost({
      log: (message) => logger.info(message),
      pinned,
      remote,
      reregister: () =>
        void this.app.getService(GatewayConnectionService)?.refreshDeviceRegistration(),
      secret: () => this.remoteControlSecret(),
    });
    this.remoteControlHost = host;
    this.remoteControlSetup = createRemoteControlSetup({
      account: () => remote.account(),
      appDir: remoteControlDir(process.resourcesPath),
      pinned,
      refresh: host.refresh,
      reregister: async () => host.reregister(),
      saveInstall: (secret, account) => {
        if (!safeStorage.isEncryptionAvailable()) return;
        store.set('remoteControlPipeSecret', safeStorage.encryptString(secret).toString('base64'));
        store.set('remoteControlAccount', account);
      },
      secret: () => this.remoteControlSecret(),
    });
    // Someone tries to view this PC while remote control is off: ask the person here to turn it on.
    this.streaming.useRemoteControlPrompt(() => this.enableRemoteControl());
    // Switching to another Windows user locks this session; coming back unlocks it.
    powerMonitor.on('lock-screen', host.changed);
    powerMonitor.on('unlock-screen', host.changed);
    void host.refresh().then((state) => logger.info(`remote control service: ${state}`));
    remote.supervisor.start();
    app.on('before-quit', () => remote.supervisor.prepareQuit(isAppRestarting()));
  }

  private remoteControlSecret() {
    const saved = this.app.storeManager.get('remoteControlPipeSecret');
    if (!saved || !safeStorage.isEncryptionAvailable()) return undefined;
    try {
      return safeStorage.decryptString(Buffer.from(saved, 'base64'));
    } catch {
      return undefined;
    }
  }

  /** Windows remote control: whether this PC supports it, its service, and who may say Yes to UAC. */
  @IpcMethod()
  async getRemoteControlStatus(): Promise<{
    admin: boolean;
    connected: boolean;
    issue?: RemoteControlIssue;
    startsWithoutPrompt: boolean;
    state: RemoteControlServiceState;
    supported: boolean;
  }> {
    const setup = this.remoteControlSetup;
    const host = this.remoteControlHost;
    if (!setup || !host)
      return {
        admin: false,
        connected: false,
        startsWithoutPrompt: false,
        state: 'missing',
        supported: false,
      };
    const [state, admin] = await Promise.all([host.refresh(), setup.isAdmin()]);
    return {
      admin,
      connected: this.remoteControl?.supervisor.isReady ?? false,
      ...host.status(state),
      state,
      supported: true,
    };
  }

  /** Turns remote control on: starts the service again, or installs it through one UAC prompt. */
  @IpcMethod()
  async enableRemoteControl(): Promise<EnableResult> {
    if (!this.remoteControlSetup) return { ok: false, reason: 'unsupported' };
    const result = await this.remoteControlSetup.enable();
    logger.info(`turning remote control on: ${'reason' in result ? result.reason : 'on'}`);
    return result;
  }

  /** Turns remote control off without UAC: the service stays installed and stopped. */
  @IpcMethod()
  async disableRemoteControl(): Promise<{ state: RemoteControlServiceState }> {
    if (!this.remoteControlSetup) return { state: remoteControlServiceState() };
    return { state: await this.remoteControlSetup.disable() };
  }

  /**
   * Streams another device of this account over Device Gateway in a new viewer window; `udid`
   * picks one of its Simulators, otherwise its first booted one. `relayOnly` (DevDock) connects
   * through TURN only.
   */
  @IpcMethod()
  async openStreamViewer(params: {
    deviceId: string;
    deviceName?: string;
    relayOnly?: boolean;
    /** From the viewer's "identity changed" page: compare digits and trust the new key. */
    retrust?: boolean;
    udid?: string;
  }): Promise<{ sessionId: string }> {
    this.assertAvailable();
    // Another Mac opens in its native viewer app, a Simulator of it too (shown first); while no
    // helper is there (it does not start on this Mac, or not yet), the Electron viewer does.
    if (this.native?.supervisor.isAttached) return this.native.openViewer(params);
    return this.streaming.openViewer(params);
  }

  /**
   * Streams another Mac of this account, or this one without `deviceId`, into the calling page's
   * Portal; ends its previous one.
   */
  @IpcMethod()
  async openStreamPortal(params: {
    deviceId?: string;
    relayOnly?: boolean;
  }): Promise<{ sessionId: string }> {
    this.assertAvailable();
    const sender = getIpcContext()?.sender;
    if (!sender) throw new Error('openStreamPortal needs a calling page');
    return this.streaming.openPortalViewer(sender, params.deviceId, params.relayOnly);
  }

  @IpcMethod()
  async closeStreamPortal(params: { sessionId: string }) {
    const sender = getIpcContext()?.sender;
    if (sender) this.streaming.closePortalViewer(sender, params.sessionId);
  }

  /** Fits the calling viewer window to a source of `width` × `height` below its toolbar. */
  @IpcMethod()
  async fitViewerWindow(params: { chromeHeight: number; height: number; width: number }) {
    const { chromeHeight, height, width } = params;
    const sender = getIpcContext()?.sender;
    if (!sender || !(width > 0) || !(height > 0) || !(chromeHeight >= 0)) return;
    fitViewerWindow(sender.id, { height, width }, chromeHeight);
  }

  /** The USDZ package the viewer draws a foldable Simulator with, from this Mac's Xcode. */
  @IpcMethod()
  async readFoldableModel(): Promise<Uint8Array | undefined> {
    return readFoldableModel();
  }

  /**
   * A process running when macOS first decided on Local Network access can stay refused after the
   * user allowed it; only a new process picks the decision up.
   */
  @IpcMethod()
  async restartApp() {
    relaunchApp(this.app, { restartStreamHost: true });
  }

  /**
   * Opens the native helper's window of what streaming needs on this Mac, in the calling page's
   * language; false where no native helper runs (the Electron path guides permission by permission).
   */
  @IpcMethod()
  async openStreamHostPermissions(params: { locale?: string }): Promise<boolean> {
    return this.native?.supervisor.showPermissions(params.locale) ?? false;
  }

  /** Whether this build ships LobeHub Remote, the native app of this account's computers (macOS). */
  @IpcMethod()
  async getRemoteAppStatus(): Promise<{ available: boolean }> {
    return { available: !!bundledRemoteApp(process.resourcesPath) };
  }

  /** Opens LobeHub Remote, as the app menu does; false where this build does not ship it. */
  @IpcMethod()
  async openRemoteApp(): Promise<boolean> {
    const remoteApp = bundledRemoteApp(process.resourcesPath);
    if (!remoteApp) return false;
    openNativeViewer([remoteApp], (message) => logger.warn(message));
    return true;
  }

  @IpcMethod()
  async openLocalNetworkSettings() {
    await openLocalNetworkSettings();
  }

  /**
   * Guides to the permission a viewer window still needs to send ⌘Tab and ⌘Space to the stream;
   * `restart` when both are allowed and only restarting the app makes them count.
   */
  @IpcMethod()
  async openSystemKeysSettings(): Promise<'guided' | 'restart'> {
    return this.streaming.guideSystemKeysPermission();
  }

  /** Viewer devices allowed to stream this Mac's desktop without asking, newest first. */
  @IpcMethod()
  async listUnattendedViewers(): Promise<
    Array<{ deviceId: string; grantedAt: number; name: string }>
  > {
    return this.streaming.unattendedViewers.list();
  }

  /** Withdraws unattended access: that viewer is asked again next time. */
  @IpcMethod()
  async revokeUnattendedViewer(params: { deviceId: string }): Promise<{ revoked: boolean }> {
    return { revoked: this.streaming.unattendedViewers.revoke(params.deviceId) };
  }

  /**
   * Pairing for unattended access (see streaming/sessions/pairing): which devices may view this
   * computer without asking (`viewers`), and which computers this device may view that way
   * (`hosts`), by device id.
   */
  @IpcMethod()
  async getPairingStatus(): Promise<{ hosts: string[]; viewers: string[] }> {
    return {
      hosts: Object.keys(this.streaming.allViewerCredentials()),
      viewers: this.streaming.unattendedViewers.list().map((viewer) => viewer.deviceId),
    };
  }

  /** Pairs this device with `deviceId`, so it may view that computer later with nobody there. */
  @IpcMethod()
  async pairDevice(params: { deviceId: string }): Promise<{ sessionId: string }> {
    return this.streaming.pairing.pairWith(params.deviceId);
  }

  /** Asks `deviceId` to pair with this computer; the answer is asked in this window. */
  @IpcMethod()
  async invitePairing(params: { deviceId: string }): Promise<{ sessionId: string }> {
    return this.streaming.pairing.invite(params.deviceId);
  }

  @IpcMethod()
  async answerPairing(params: { choice: 'allow' | 'deny'; requestId: number }) {
    this.streaming.pairing.answer(params.requestId, params.choice);
  }

  @IpcMethod()
  async cancelPairing(params: { sessionId: string }) {
    this.streaming.pairing.cancel(params.sessionId);
  }

  /** Whether the account's devices open this Mac's Simulators without asking (default on). */
  @IpcMethod()
  async getSimulatorTrust(): Promise<boolean> {
    return this.app.storeManager.get('streamingSimulatorsTrustAccount', true);
  }

  @IpcMethod()
  async setSimulatorTrust(params: { enabled: boolean }) {
    this.app.storeManager.set('streamingSimulatorsTrustAccount', params.enabled);
  }

  /** M0 harness: stream a local Simulator to a viewer window over localhost. */
  @IpcMethod()
  async openLoopbackViewer(params: { probe?: boolean; udid: string }): Promise<void> {
    this.assertAvailable();
    openLoopbackViewer({
      browsers: this.app.browserManager,
      keyboard: this.streaming.viewerKeyboard,
      probe: params.probe,
      udid: params.udid,
    });
  }
}
