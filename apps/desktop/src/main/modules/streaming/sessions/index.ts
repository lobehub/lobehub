import { existsSync } from 'node:fs';
import path from 'node:path';

import type { GatewayClient } from '@lobechat/device-gateway-client';
import {
  app,
  app as electronApp,
  BrowserWindow,
  dialog,
  Menu,
  MessageChannelMain,
  nativeImage,
  powerSaveBlocker,
  safeStorage,
  Tray as ElectronTray,
  type WebContents,
} from 'electron';

import { mainDir } from '@/const/dir';
import type { App } from '@/core/App';
import { createLogger } from '@/utils/logger';
import { relaunchApp } from '@/utils/relaunchApp';

import {
  askDesktopConsent,
  CONSENT_BUTTONS,
  createDesktopAuthorizer,
} from '../consent/desktopConsent';
import {
  type PresenceTray,
  PublishingPresence,
  type PublishingSessionInfo,
} from '../consent/publishingPresence';
import { UnattendedViewers } from '../consent/unattendedViewers';
import { ViewerCredentials } from '../consent/viewerCredentials';
import { daemonFiles } from '../daemon/files';
import { connectJson } from '../daemon/jsonSocket';
import { spawnStreamDaemon } from '../daemon/spawnDaemon';
import { StreamDaemonSupervisor } from '../daemon/supervisor';
import { forkStreamHost } from '../host/hostProcess';
import { STREAM_TOOLS_DIR_ENV } from '../host/shellModules';
import { streamingCapabilities } from './capabilities';
import { createLocalNetworkNotice } from './localNetworkRecovery';
import { LocalSessions } from './localSessions';
import { PortalViewers } from './portalViewers';
import { StreamingSessionManager } from './sessionManager';
import { createViewerKeyboard, type ViewerKeyboard } from './viewerKeyboard';
import { openViewerWindow } from './viewerWindow';

const logger = createLogger('streaming:sessions');

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * The consent dialog, as a sheet on a small always-on-top window of its own so it shows over
 * whatever is in front. Not app-modal: an app-modal message box ignores its abort signal on macOS
 * (measured), so the 30-second timeout could never close it.
 */
const showConsentDialog = async (t: Translate, viewerName: string, signal: AbortSignal) => {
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
  const deny = CONSENT_BUTTONS.indexOf('deny');
  try {
    const { response } = await dialog.showMessageBox(host, {
      buttons: CONSENT_BUTTONS.map((choice) => t(`streamingConsent.${choice}`)),
      cancelId: deny,
      defaultId: deny,
      detail: t('streamingConsent.detail'),
      message: t('streamingConsent.message', { viewer: viewerName }),
      noLink: true,
      signal,
      title: t('streamingConsent.title'),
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

/** A menubar item of its own: it must show while streaming even when the app tray is hidden. */
const createPresenceTray = (): PresenceTray => {
  const tray = new ElectronTray(nativeImage.createEmpty());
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
    setTitle: (title) => tray.setTitle(title),
  };
};

/** Opt-in while it is new: publish from the stream host daemon so sessions outlive app updates. */
const streamDaemonEnabled = (app: App) =>
  process.platform === 'darwin' &&
  (process.env.LOBEHUB_STREAM_DAEMON === '1' ||
    app.storeManager.get('streamingHostDaemon', false) === true);

/**
 * Device streaming in the main process: the sessions over the personal gateway connection, and
 * what they need from Electron — the desktop consent dialog, unattended credentials kept in the
 * settings store (hashes) and the keychain (the viewer's own), the menubar indicator and keeping
 * the Mac awake while it is streamed.
 */
export class StreamingRuntime {
  readonly sessions: StreamingSessionManager;
  readonly unattendedViewers: UnattendedViewers;
  private readonly portalViewers: PortalViewers;
  readonly viewerKeyboard: ViewerKeyboard;
  /** Publishes this Mac from outside the app when enabled; the app's own sessions are the fallback. */
  private readonly daemon?: StreamDaemonSupervisor;
  private appPublishing: PublishingSessionInfo[] = [];
  private daemonPublishing: PublishingSessionInfo[] = [];

  constructor(private readonly app: App) {
    const store = app.storeManager;
    const dialogT: Translate = app.i18n.ns('dialog');
    const menuT: Translate = app.i18n.ns('menu');

    this.unattendedViewers = new UnattendedViewers({
      read: () => store.get('streamingUnattendedViewers', {}),
      write: (value) => {
        store.set('streamingUnattendedViewers', value);
        this.daemon?.setViewers(value);
      },
    });
    const viewerCredentials = new ViewerCredentials(
      {
        read: () => store.get('streamingViewerCredentials', {}),
        write: (value) => store.set('streamingViewerCredentials', value),
      },
      {
        decrypt: (encrypted) => safeStorage.decryptString(encrypted),
        encrypt: (plain) => safeStorage.encryptString(plain),
        isAvailable: () => safeStorage.isEncryptionAvailable(),
      },
    );
    const presence = new PublishingPresence({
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
        this.sessions.close(sessionId, 'disconnected_on_host');
        this.daemon?.endSession(sessionId);
      },
      // The display must stay on to be captured; this also keeps the system awake.
      power: {
        start: () => powerSaveBlocker.start('prevent-display-sleep'),
        stop: (id) => powerSaveBlocker.stop(id),
      },
    });

    const notifyLocalNetworkDenied = createLocalNetworkNotice({
      // A fresh process picks up the Local Network decision; the daemon must be one too.
      relaunch: () => relaunchApp(app, { restartStreamHost: true }),
      t: dialogT,
    });

    const authorizeDesktop = createDesktopAuthorizer({
      ask: (viewerName) =>
        askDesktopConsent((signal) => showConsentDialog(dialogT, viewerName, signal)),
      viewers: this.unattendedViewers,
    });
    const showPresence = () => presence.update([...this.appPublishing, ...this.daemonPublishing]);

    this.sessions = new StreamingSessionManager({
      authorizeDesktop,
      createHost: forkStreamHost,
      log: (message) => logger.info(message),
      onEnded: (sessionId, reason) => logger.info(`stream session ${sessionId} ended: ${reason}`),
      onLocalNetworkDenied: (role) => {
        if (role === 'publisher') notifyLocalNetworkDenied();
      },
      onPublishingChanged: (sessions) => {
        this.appPublishing = sessions;
        showPresence();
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

    const daemonScript = path.join(mainDir, '../streamHost/streamDaemon.js');
    if (streamDaemonEnabled(app) && existsSync(daemonScript)) {
      const userDataDir = electronApp.getPath('userData');
      this.daemon = new StreamDaemonSupervisor({
        // The daemon counts as current when it runs the bundle of the core this app runs.
        appVersion: daemonScript,
        authorize: authorizeDesktop,
        connect: () => connectJson(daemonFiles(userDataDir).socket),
        log: (message) => logger.info(message),
        onLocalNetworkDenied: notifyLocalNetworkDenied,
        onPublishing: (sessions) => {
          this.daemonPublishing = sessions;
          showPresence();
        },
        spawn: () =>
          spawnStreamDaemon(
            daemonScript,
            {
              shellNodeModules: electronApp.isPackaged
                ? path.join(electronApp.getAppPath(), 'node_modules')
                : undefined,
              toolsDir:
                process.env[STREAM_TOOLS_DIR_ENV] ?? path.join(userDataDir, 'streaming-tools'),
              userDataDir,
              version: daemonScript,
            },
            (message) => logger.warn(message),
          ),
      });
      this.daemon.setViewers(store.get('streamingUnattendedViewers', {}));
      this.daemon.start();
    }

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
      resumeShortcuts: () => app.shortcutManager.resume(),
      setMenu: (menu) => Menu.setApplicationMenu(menu),
      suspendShortcuts: () => app.shortcutManager.suspend(),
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

  /** On quit: an app restart keeps the daemon's sessions, a user quit ends them. */
  prepareQuit(restarting: boolean) {
    this.daemon?.prepareQuit(restarting);
  }

  /** Binds streaming to the personal gateway connection `client`. */
  serve(client: GatewayClient) {
    client.setCapabilities(streamingCapabilities());
    this.sessions.attachGateway({
      get connected() {
        return client.connectionStatus === 'connected';
      },
      onStreamSignal: (listener) => client.on('stream_signal', listener),
      sendStreamSignal: (signal) => client.sendStreamSignal(signal),
    });
    // The stream host daemon connects as this device with the same sign-in.
    const shareSignIn = () => {
      const { gatewayUrl, serverUrl, token, userId } = client.credentials;
      if (serverUrl && userId)
        this.daemon?.setGateway({
          deviceId: client.currentDeviceId,
          gatewayUrl,
          serverUrl,
          token,
          userId,
        });
    };
    shareSignIn();
    client.on('token_changed', shareSignIn);
    // `disconnected` is final (sign-out, manual disconnect); a network drop reports `reconnecting`
    // and leaves the peer-to-peer sessions running.
    client.on('status_changed', (status) => {
      if (status === 'connected') this.sessions.gatewayConnected();
      if (status !== 'disconnected') return;
      this.sessions.stopAll('signed_out');
      this.daemon?.setGateway(undefined);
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
    udid?: string;
  }) {
    // The host is started once the gateway returns ICE servers, after it holds the window's port.
    const { host, sessionId } = this.sessions.openViewer(options.deviceId, {
      relayOnly: options.relayOnly,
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
