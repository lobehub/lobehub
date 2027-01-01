import { existsSync } from 'node:fs';
import path from 'node:path';

import type { DeviceCapabilities, GatewayClient } from '@lobechat/device-gateway-client';
import type { GuidedPermission, MainBroadcastParams } from '@lobechat/electron-client-ipc';
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  MessageChannelMain,
  nativeImage,
  powerSaveBlocker,
  safeStorage,
  shell,
  Tray as ElectronTray,
  type WebContents,
} from 'electron';

import { resourcesDir } from '@/const/dir';
import type { App } from '@/core/App';
import { getSettingsPaneUrl } from '@/modules/permissionGuide/settingsPanes';
import DeviceSecretSrv from '@/services/deviceSecretSrv';
import { createLogger } from '@/utils/logger';
import { relaunchApp } from '@/utils/relaunchApp';

import {
  askDesktopConsent,
  CONSENT_BUTTONS,
  CONSENT_TIMEOUT_MS,
  type ConsentPrompt,
  createDesktopAuthorizer,
} from '../consent/desktopConsent';
import {
  type PresenceTray,
  PublishingPresence,
  type PublishingSessionInfo,
} from '../consent/publishingPresence';
import { UnattendedViewers } from '../consent/unattendedViewers';
import { ViewerCredentials } from '../consent/viewerCredentials';
import { forkStreamHost } from '../host/hostProcess';
import { PeerIdentities } from '../identity/peerIdentities';
import { mergePublishing, type NativeStreaming } from '../native/nativeStreaming';
import { remoteControlFacts } from '../native/remoteControlCondition';
import { PROMPT_STARTING_MS, RemoteControlPrompt } from '../native/remoteControlPrompt';
import { remoteControlServiceState } from '../native/remoteControlService';
import { electronPublishesDesktop, publishRefusal } from '../publishing';
import { createLocalNetworkNotice } from './localNetworkRecovery';
import { LocalSessions } from './localSessions';
import { PortalViewers } from './portalViewers';
import { StreamingSessionManager } from './sessionManager';
import { createSystemKeys, missingSystemKeysPermission, systemKeysSupported } from './systemKeys';
import { createViewerKeyboard, type ViewerKeyboard } from './viewerKeyboard';
import { openViewerWindow } from './viewerWindow';

const logger = createLogger('streaming:sessions');

/** What the runtime needs of a native publisher: the Mac helper and the Windows service share it. */
type NativePublisher = Pick<NativeStreaming, 'follow' | 'supervisor' | 'viewersChanged'>;

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * What this app's own gateway connection can publish. Every Desktop can view; a Mac publishes its
 * desktop, and Simulators need CoreSimulator (installed with Xcode). Windows publishes through its
 * remote control service, whose publisher declares the desktop on a connection of its own.
 */
export const streamingCapabilities = (): DeviceCapabilities => {
  const mac = process.platform === 'darwin';
  return {
    streaming: {
      desktop: electronPublishesDesktop(),
      simulator: mac && existsSync('/Library/Developer/PrivateFrameworks/CoreSimulator.framework'),
    },
  };
};

/**
 * The consent dialog, as a sheet on a small always-on-top window of its own so it shows over
 * whatever is in front. Not app-modal: an app-modal message box ignores its abort signal on macOS
 * (measured), so the 30-second timeout could never close it.
 */
/**
 * Windows, remote control not on yet: may a viewer that just tried to connect turn it on? On top of
 * everything like the consent dialog; Not Now is the default, and closing it or no answer refuses.
 */
const showRemoteControlPrompt = async (
  t: Translate,
  viewerName: string | undefined,
  signal: AbortSignal,
) => {
  const host = new BrowserWindow({
    alwaysOnTop: true,
    fullscreenable: false,
    height: 200,
    maximizable: false,
    minimizable: false,
    resizable: false,
    title: t('remoteControlPrompt.title'),
    width: 480,
  });
  try {
    const { response } = await dialog.showMessageBox(host, {
      buttons: [t('remoteControlPrompt.deny'), t('remoteControlPrompt.allow')],
      cancelId: 0,
      defaultId: 0,
      detail: t('remoteControlPrompt.detail'),
      message: t('remoteControlPrompt.message', {
        viewer: viewerName ?? t('remoteControlPrompt.someone'),
      }),
      noLink: true,
      signal,
      title: t('remoteControlPrompt.title'),
      type: 'question',
    });
    return response === 1 && !signal.aborted;
  } finally {
    host.destroy();
  }
};

/** The buttons of the consent dialog: "always allow" only for a viewer that can compare digits. */
const consentChoices = (prompt: ConsentPrompt) =>
  prompt.offerAlways ? CONSENT_BUTTONS : CONSENT_BUTTONS.filter((choice) => choice !== 'always');

/** What the consent dialog says, by why it asks. */
const consentText = (t: Translate, prompt: ConsentPrompt) => {
  const pc = process.platform === 'win32';
  const viewer = prompt.viewerName;
  // A Windows PC is asked by its service-side app: no hidden display for single windows there.
  const access = t(pc ? 'streamingConsent.detailPc' : 'streamingConsent.detail');
  switch (prompt.kind) {
    case 'changed': {
      return {
        detail: [t('streamingConsent.changedDetail', { code: prompt.code }), access].join('\n\n'),
        message: t('streamingConsent.changedMessage', { viewer }),
      };
    }
    case 'confirm': {
      return {
        detail: [t('streamingConsent.confirmDetail', { code: prompt.code }), access].join('\n\n'),
        message: t(pc ? 'streamingConsent.messagePc' : 'streamingConsent.message', { viewer }),
      };
    }
    default: {
      return {
        detail: prompt.unverified
          ? [t('streamingConsent.unverifiedDetail'), access].join('\n\n')
          : access,
        message: t(pc ? 'streamingConsent.messagePc' : 'streamingConsent.message', { viewer }),
      };
    }
  }
};

/**
 * After "always allow": do the six digits here match the viewer's screen? Only then is the viewer
 * allowed from now on. Not matching is the default, and closing it or no answer refuses.
 */
const showCodeConfirmation = async (
  t: Translate,
  viewerName: string,
  code: string,
  signal: AbortSignal,
) => {
  const host = new BrowserWindow({
    alwaysOnTop: true,
    fullscreenable: false,
    height: 200,
    maximizable: false,
    minimizable: false,
    resizable: false,
    title: t('streamingConsent.title'),
    width: 480,
  });
  host.setVisibleOnAllWorkspaces(true);
  try {
    const { response } = await dialog.showMessageBox(host, {
      buttons: [t('streamingConsent.codeMismatch'), t('streamingConsent.codeMatch')],
      cancelId: 0,
      defaultId: 0,
      detail: t('streamingConsent.codeDetail', { viewer: viewerName }),
      message: t('streamingConsent.codeMessage', { code }),
      noLink: true,
      signal,
      title: t('streamingConsent.title'),
      type: 'question',
    });
    return response === 1 && !signal.aborted;
  } finally {
    host.destroy();
  }
};

const showConsentDialog = async (t: Translate, prompt: ConsentPrompt, signal: AbortSignal) => {
  const host = new BrowserWindow({
    alwaysOnTop: true,
    fullscreenable: false,
    height: 200,
    maximizable: false,
    minimizable: false,
    resizable: false,
    title: t('streamingConsent.title'),
    width: 480,
  });
  host.setVisibleOnAllWorkspaces(true);
  if (process.platform === 'darwin') app.focus({ steal: true });
  const choices = consentChoices(prompt);
  const deny = choices.indexOf('deny');
  const { detail, message } = consentText(t, prompt);
  try {
    const { response } = await dialog.showMessageBox(host, {
      buttons: choices.map((choice) => t(`streamingConsent.${choice}`)),
      cancelId: deny,
      defaultId: deny,
      detail,
      message,
      noLink: true,
      signal,
      title: t(
        prompt.kind === 'changed' ? 'streamingConsent.changedTitle' : 'streamingConsent.title',
      ),
      type: 'warning',
    });
    return response;
  } finally {
    host.destroy();
  }
};

/**
 * The app menu while a viewer window is focused. Its shortcuts are shown but not registered, so
 * the keys reach the stream; the items stay reachable with the mouse.
 */
const buildViewerMenu = (t: Translate) =>
  Menu.buildFromTemplate([
    ...(process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              {
                accelerator: 'Command+Q',
                click: () => app.quit(),
                label: t('file.quit'),
                registerAccelerator: false,
              },
            ],
          },
        ]
      : []),
    {
      label: t('window.title'),
      submenu: [
        {
          accelerator: 'CommandOrControl+W',
          click: (_item, window) => window?.close(),
          label: t('window.close'),
          registerAccelerator: false,
        },
      ],
    },
  ]);

/**
 * A menubar item of its own: it must show while streaming even when the app tray is hidden. macOS
 * shows its title in the menu bar; Windows has no tray titles, so it gets the app's icon in the
 * notification area with the title as its tooltip.
 */
const createPresenceTray = (): PresenceTray => {
  const mac = process.platform === 'darwin';
  const tray = new ElectronTray(
    mac
      ? nativeImage.createEmpty()
      : nativeImage.createFromPath(path.join(resourcesDir, 'tray.png')),
  );
  return {
    destroy: () => tray.destroy(),
    setMenu: (items) =>
      tray.setContextMenu(
        Menu.buildFromTemplate(
          items.map((item) =>
            item.type === 'separator'
              ? { type: 'separator' }
              : item.type === 'info'
                ? { enabled: false, label: item.label }
                : { click: item.onClick, label: item.label },
          ),
        ),
      ),
    setTitle: (title) => (mac ? tray.setTitle(title) : tray.setToolTip(title)),
  };
};

/**
 * Device streaming in the main process: the sessions over the personal gateway connection, and
 * what they need from Electron — the desktop consent dialog, unattended credentials kept in the
 * settings store (hashes) and the keychain (the viewer's own), the menubar indicator and keeping
 * the Mac awake while it is streamed.
 */
export class StreamingRuntime {
  readonly sessions: StreamingSessionManager;
  readonly unattendedViewers: UnattendedViewers;
  /** The identity keys of the other devices this one streamed with, pinned on first use. */
  readonly peerIdentities: PeerIdentities;
  /** This app's own gateway connection, whose device id its stream sessions sign. */
  private client?: GatewayClient;
  /** The desktop consent, shared by the Electron and the native publisher. */
  readonly authorizeDesktop: ReturnType<typeof createDesktopAuthorizer>;
  private readonly viewerCredentials: ViewerCredentials;
  private readonly portalViewers: PortalViewers;
  private readonly presence: PublishingPresence;
  private electronPublishing: PublishingSessionInfo[] = [];
  private nativePublishing: PublishingSessionInfo[] = [];
  private remoteControlPrompt?: RemoteControlPrompt;
  /** Viewers the person at this PC turned remote control on for, until when their next session passes. */
  private readonly promptApproved = new Map<string, number>();
  private native?: NativePublisher;
  /** Tells the person at this Mac that macOS keeps streaming off the local network, and how to fix it. */
  readonly notifyLocalNetworkDenied: () => void;
  readonly viewerKeyboard: ViewerKeyboard;

  constructor(private readonly app: App) {
    const store = app.storeManager;
    const dialogT: Translate = app.i18n.ns('dialog');
    const menuT: Translate = app.i18n.ns('menu');

    this.unattendedViewers = new UnattendedViewers({
      read: () => store.get('streamingUnattendedViewers', {}),
      write: (value) => {
        store.set('streamingUnattendedViewers', value);
        this.native?.viewersChanged();
      },
    });
    const viewerCredentials = (this.viewerCredentials = new ViewerCredentials(
      {
        read: () => store.get('streamingViewerCredentials', {}),
        write: (value) => store.set('streamingViewerCredentials', value),
      },
      {
        decrypt: (encrypted) => safeStorage.decryptString(encrypted),
        encrypt: (plain) => safeStorage.encryptString(plain),
        isAvailable: () => safeStorage.isEncryptionAvailable(),
      },
    ));
    this.presence = new PublishingPresence({
      createTray: createPresenceTray,
      labels: {
        disconnect: (viewer) => menuT('streaming.disconnect', { viewer }),
        get display() {
          return menuT('streaming.desktop');
        },
        get title() {
          return menuT('streaming.title');
        },
        viewing: (viewer, source, minutes) =>
          source === undefined
            ? menuT('streaming.connected', { minutes, viewer })
            : menuT('streaming.viewing', { minutes, source, viewer }),
      },
      onDisconnect: (sessionId) => {
        if (this.nativePublishing.some((session) => session.id === sessionId))
          this.native?.supervisor.endSession(sessionId);
        else this.sessions.close(sessionId, 'disconnected_on_host');
      },
      // The display must stay on to be captured; this also keeps the system awake.
      power: {
        start: () => powerSaveBlocker.start('prevent-display-sleep'),
        stop: (id) => powerSaveBlocker.stop(id),
      },
    });

    const notifyLocalNetworkDenied = (this.notifyLocalNetworkDenied = createLocalNetworkNotice({
      relaunch: () => relaunchApp(app),
      t: dialogT,
    }));

    this.peerIdentities = new PeerIdentities({
      read: () => store.get('streamingPeerIdentities', {}),
      write: (value) => store.set('streamingPeerIdentities', value),
    });
    // Credentials from before they were bound to the viewer's key: every viewer is asked again.
    this.unattendedViewers.pruneLegacy();
    const authorize = createDesktopAuthorizer({
      ask: (prompt) =>
        askDesktopConsent(
          (signal) => showConsentDialog(dialogT, prompt, signal),
          consentChoices(prompt),
        ),
      confirmCode: async (viewerName, code) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), CONSENT_TIMEOUT_MS);
        try {
          return await showCodeConfirmation(dialogT, viewerName, code, controller.signal);
        } catch {
          return false;
        } finally {
          clearTimeout(timer);
        }
      },
      peers: this.peerIdentities,
      viewers: this.unattendedViewers,
    });
    // A viewer the person at this PC just turned remote control on for is not asked a second time.
    this.authorizeDesktop = async (viewerDeviceId, viewerName, credential, identity, onCode) => {
      const until = this.promptApproved.get(viewerDeviceId);
      if (until !== undefined) {
        this.promptApproved.delete(viewerDeviceId);
        if (Date.now() < until) return { granted: true };
      }
      return authorize(viewerDeviceId, viewerName, credential, identity, onCode);
    };
    // Without a keychain there is no identity: sessions then go out unsigned, as an older client's.
    const deviceSecret = () => app.getService(DeviceSecretSrv);
    this.sessions = new StreamingSessionManager({
      authorizeDesktop: this.authorizeDesktop,
      canPublish: () => electronPublishesDesktop(),
      createHost: forkStreamHost,
      identity: {
        ownDeviceId: () => this.client?.currentDeviceId,
        ownPublicKey: () => {
          try {
            return deviceSecret()?.getIdentity().identityPublicKey;
          } catch (error) {
            logger.warn('No device identity to sign stream sessions with', error);
            return undefined;
          }
        },
        peers: this.peerIdentities,
        sign: (fields) => deviceSecret()?.signStreamIdentity(fields),
      },
      log: (message) => logger.info(message),
      onEnded: (sessionId, reason) => logger.info(`stream session ${sessionId} ended: ${reason}`),
      refusal: (viewerDeviceId) => {
        const base = publishRefusal();
        const reason = this.remoteControlPrompt?.refuse(viewerDeviceId, base) ?? base;
        if (process.platform === 'win32') {
          // What the code was read from, for whoever reads this log after a viewer was turned down.
          logger.info(
            `remote control: service ${remoteControlServiceState()}, ${JSON.stringify(remoteControlFacts())}`,
          );
        }
        return reason;
      },
      onLocalNetworkDenied: (role) => {
        if (role === 'publisher') notifyLocalNetworkDenied();
      },
      onPermissionNeeded: (permission) => void this.guidePermission(permission),
      onPublishingChanged: (sessions) => {
        this.electronPublishing = sessions;
        this.presence.update(mergePublishing(this.electronPublishing, this.nativePublishing));
      },
      viewerCredentials: {
        get: (publisherDeviceId) => viewerCredentials.get(publisherDeviceId),
        save: (publisherDeviceId, credential) => {
          if (!viewerCredentials.save(publisherDeviceId, credential)) {
            logger.warn('No secure storage: the streamed Mac will ask again next time');
          }
        },
      },
    });

    this.viewerKeyboard = createViewerKeyboard<Menu>({
      buildViewerMenu: () => {
        try {
          return buildViewerMenu(menuT);
        } catch (error) {
          // A window focused before the main-process i18n is ready (the dev loopback viewer).
          logger.warn('Viewer menu labels unavailable, using an empty menu', error);
          return Menu.buildFromTemplate([]);
        }
      },
      getMenu: () => Menu.getApplicationMenu(),
      onSystemKeys: (windowId, taken) => {
        const state: MainBroadcastParams<'streamSystemKeysChanged'> = { taken };
        BrowserWindow.fromId(windowId)?.webContents.send('streamSystemKeysChanged', state);
      },
      resumeShortcuts: () => app.shortcutManager.resume(),
      setMenu: (menu) => Menu.setApplicationMenu(menu),
      suspendShortcuts: () => app.shortcutManager.suspend(),
      takeSystemKeys: systemKeysSupported() ? createSystemKeys(logger) : undefined,
    });

    const localSessions = new LocalSessions({ createHost: forkStreamHost });
    this.portalViewers = new PortalViewers({
      closeSession: (sessionId) => {
        this.sessions.close(sessionId, 'viewer_closed');
        localSessions.close(sessionId, 'viewer_closed');
      },
      createChannel: () => new MessageChannelMain(),
      openSession: (deviceId, relayOnly) =>
        deviceId ? this.sessions.openViewer(deviceId, { relayOnly }) : localSessions.open(),
    });
  }

  /** Binds streaming to the personal gateway connection `client`. */
  /**
   * Guides the person at this Mac to a permission streaming lacks with the onboarding's floating
   * guide over System Settings (on macOS 27.3 control lives in System & App Protection Override,
   * where the app has to be added by hand); where that cannot run, opens the pane alone.
   */
  async guidePermission(permission: GuidedPermission, options?: { relaunch?: boolean }) {
    if (await this.app.permissionGuide.open(permission, options)) return;
    await shell.openExternal(getSettingsPaneUrl(permission));
  }

  /**
   * Guides this Mac's user to what a viewer window needs to take ⌘Tab and ⌘Space; `restart` when
   * both are allowed already and only a new process picks them up.
   */
  async guideSystemKeysPermission(): Promise<'guided' | 'restart'> {
    const missing = systemKeysSupported() ? missingSystemKeysPermission() : undefined;
    if (!missing) return 'restart';
    await this.guidePermission(missing);
    return 'guided';
  }

  /** What other Macs issued this device, for the native viewer apps' sessions. */
  allViewerCredentials() {
    return this.viewerCredentials.all();
  }

  saveViewerCredential(publisherDeviceId: string, credential: string) {
    if (!this.viewerCredentials.save(publisherDeviceId, credential)) {
      logger.warn('No secure storage: the streamed Mac will ask again next time');
    }
  }

  /**
   * Windows: when a viewer finds remote control off, ask the person at this PC whether to turn it
   * on (`enable`, one UAC prompt), instead of only turning the viewer down.
   */
  useRemoteControlPrompt(enable: () => Promise<{ ok: true } | { ok: false; reason: string }>) {
    const dialogT: Translate = this.app.i18n.ns('dialog');
    this.remoteControlPrompt = new RemoteControlPrompt({
      approve: (viewerDeviceId) =>
        this.promptApproved.set(viewerDeviceId, Date.now() + 2 * PROMPT_STARTING_MS),
      ask: (viewerName, signal) => showRemoteControlPrompt(dialogT, viewerName, signal),
      enable,
      log: (message) => logger.info(message),
      viewerName: (viewerDeviceId) =>
        this.unattendedViewers.list().find((viewer) => viewer.deviceId === viewerDeviceId)?.name,
    });
  }

  /** The Mac helper, or the Windows remote control service's publisher. */
  attachNative(native: NativePublisher) {
    this.native = native;
  }

  setNativePublishing(sessions: PublishingSessionInfo[]) {
    this.nativePublishing = sessions;
    this.presence.update(mergePublishing(this.electronPublishing, this.nativePublishing));
  }

  /** `connectionStatus`: the app's personal connection, which the native helper's sign-in follows. */
  serve(client: GatewayClient, connectionStatus?: () => string | undefined) {
    this.client = client;
    client.setCapabilities(streamingCapabilities());
    if (this.native && connectionStatus) this.native.follow(client, connectionStatus);
    this.sessions.attachGateway({
      get connected() {
        return client.connectionStatus === 'connected';
      },
      onStreamSignal: (listener) => client.on('stream_signal', listener),
      sendStreamSignal: (signal) => client.sendStreamSignal(signal),
    });
    // `disconnected` is final (sign-out, manual disconnect); a network drop reports `reconnecting`
    // and leaves the peer-to-peer sessions running.
    client.on('status_changed', (status) => {
      if (status === 'connected') this.sessions.gatewayConnected();
      if (status === 'disconnected') this.sessions.stopAll('signed_out');
    });
  }

  /**
   * Streams `deviceId`, or this Mac when absent, into `page` (the Portal of an app window), ending
   * its previous session.
   */
  openPortalViewer(page: WebContents, deviceId?: string, relayOnly?: boolean) {
    return this.portalViewers.open(page, deviceId, relayOnly);
  }

  closePortalViewer(page: WebContents, sessionId: string) {
    this.portalViewers.close(page, sessionId);
  }

  /** Opens a viewer window streaming `deviceId`; `udid` picks its Simulator when listed. */
  async openViewer(options: {
    deviceId: string;
    deviceName?: string;
    relayOnly?: boolean;
    /** Trust the publisher's changed identity key again once both screens showed the same digits. */
    retrust?: boolean;
    udid?: string;
  }) {
    // The host is started once the gateway returns ICE servers, after it holds the window's port.
    const { host, sessionId } = this.sessions.openViewer(options.deviceId, {
      relayOnly: options.relayOnly,
      retrust: options.retrust,
    });
    openViewerWindow({
      browsers: this.app.browserManager,
      deviceId: options.deviceId,
      host,
      keyboard: this.viewerKeyboard,
      onClosed: () => this.sessions.close(sessionId, 'viewer_closed'),
      title: options.deviceName ?? options.deviceId,
      udid: options.udid,
    });
    return { sessionId };
  }
}
