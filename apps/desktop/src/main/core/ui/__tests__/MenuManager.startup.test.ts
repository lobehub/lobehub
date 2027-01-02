import { Menu } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { PublishingPresence } from '@/modules/streaming/consent/publishingPresence';
import type { JsonLink } from '@/modules/streaming/native/jsonSocket';
import {
  type AppToHelper,
  type HelperToApp,
  NATIVE_HELPER_PROTOCOL,
} from '@/modules/streaming/native/protocol';
import { NativeHelperSupervisor } from '@/modules/streaming/native/supervisor';

import type { App } from '../../App';
import { I18nManager } from '../../infrastructure/I18nManager';
import { MenuManager } from '../MenuManager';

vi.mock('electron', () => ({
  app: {
    dock: { setMenu: vi.fn() },
    getAppPath: () => '/mock/app',
    getLocale: () => 'en-US',
    getName: () => 'LobeHub',
    getPath: (type: string) => `/mock/${type}`,
    getPreferredSystemLanguages: () => ['en-US'],
  },
  Menu: {
    buildFromTemplate: vi.fn((template) => ({ template })),
    setApplicationMenu: vi.fn(),
  },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
}));

vi.mock('electron-is', () => ({ macOS: () => true }));
vi.mock('@/const/env', () => ({ isDev: false, isMac: true, isWindows: false }));
vi.mock('@/menus', async () => {
  const { MacOSMenu } = await import('@/menus/impls/macOS');
  return { createMenuImpl: (app: App) => new MacOSMenu(app) };
});

describe('startup with a streaming helper left by the previous app', () => {
  it('starts i18n for the helper before the updater is loaded, then builds the menus', async () => {
    const app = {
      browserManager: { getMainWindow: vi.fn() },
      screenCaptureManager: {},
      storeManager: { get: () => 'auto' },
    } as unknown as App;
    app.i18n = new I18nManager(app);
    app.menuManager = new MenuManager(app);

    const createTray = vi.fn(() => ({ destroy: vi.fn(), setMenu: vi.fn(), setTitle: vi.fn() }));
    const initI18n = vi.fn(() => app.i18n.init());
    const t = (key: string) => app.i18n.ns('menu')(key);
    const presence = new PublishingPresence({
      createTray,
      labels: {
        disconnect: () => t('streaming.disconnect'),
        display: 'Desktop',
        get title() {
          return t('streaming.title');
        },
        viewing: () => t('streaming.connected'),
      },
      onDisconnect: vi.fn(),
      power: { start: () => 1, stop: vi.fn() },
      whenLabelsReady: initI18n,
    });

    let receive!: (message: HelperToApp) => void;
    const link: JsonLink<HelperToApp, AppToHelper> = {
      close: vi.fn(),
      onClose: vi.fn(),
      onMessage: (listener) => (receive = listener),
      send: vi.fn(),
    };
    const supervisor = new NativeHelperSupervisor({
      appVersion: '2.0.0',
      authorize: async () => ({ granted: false }),
      connect: async () => link,
      log: vi.fn(),
      onLocalNetworkDenied: vi.fn(),
      onPermissionNeeded: vi.fn(),
      onPublishing: (sessions) => presence.update(sessions),
      onViewerCredential: vi.fn(),
      spawn: vi.fn(),
    });
    supervisor.start();
    await vi.waitFor(() => expect(receive).toBeDefined());

    // What a helper of the previous version answers the hello with.
    receive({ helperVersion: '1.0.0', pid: 1, protocol: NATIVE_HELPER_PROTOCOL, type: 'welcome' });
    receive({
      sessions: [{ id: 's1', startedAt: Date.now(), viewerName: 'MacBook Air' }],
      type: 'publishing',
    });

    expect(initI18n).toHaveBeenCalledTimes(1);
    await expect(initI18n.mock.results[0].value).resolves.toBeDefined();
    await vi.waitFor(() => expect(createTray).toHaveBeenCalledTimes(1));
    expect(Menu.setApplicationMenu).not.toHaveBeenCalled();

    app.updaterManager = { getUpdaterState: () => ({ stage: 'idle' }) } as App['updaterManager'];
    app.menuManager.initialize();
    expect(Menu.setApplicationMenu).toHaveBeenCalledTimes(1);

    presence.update([]);
    supervisor.prepareQuit(true);
  });
});
