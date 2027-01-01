import type * as fs from 'node:fs';

import { app, Menu, shell } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';
import menuTranslations from '@/locales/default/menu';

import { MacOSMenu } from './macOS';

const remoteApp = vi.hoisted(() => ({ exists: true, opened: [] as string[][] }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    existsSync: vi.fn((target: string) =>
      String(target).endsWith('LobeHub Remote.app') ? remoteApp.exists : actual.existsSync(target),
    ),
  };
});
vi.mock('@/modules/streaming/native/spawnHelper', () => ({
  nativeViewerAppPath: () => '/Applications/LobeHub.app/Contents/Helpers/LobeHub Remote.app',
  openNativeViewer: (args: string[]) => remoteApp.opened.push(args),
}));

// Mock Electron modules
vi.mock('electron', () => ({
  BrowserWindow: {
    getFocusedWindow: vi.fn(() => null),
  },
  Menu: {
    buildFromTemplate: vi.fn((template) => ({ template })),
    setApplicationMenu: vi.fn(),
  },
  app: {
    dock: {
      setMenu: vi.fn(),
    },
    getAppPath: vi.fn(() => '/mock/app/path'),
    getName: vi.fn(() => 'LobeChat'),
    getPath: vi.fn((type: string) => {
      if (type === 'logs') return '/path/to/logs';
      if (type === 'userData') return '/path/to/userData';
      if (type === 'cache') return '/path/to/cache';
      return '/path/to/default';
    }),
  },
  shell: {
    openExternal: vi.fn(),
    openPath: vi.fn(() => Promise.resolve('')),
  },
}));

vi.mock('@/utils/platform', () => ({
  macOS: vi.fn(() => true),
}));

// Mock isDev
vi.mock('@/const/env', () => ({
  isDev: false,
}));

// Mock App instance
const createMockApp = () => {
  const mockT = vi.fn((key: string, params?: any) => {
    let translation = menuTranslations[key as keyof typeof menuTranslations] || key;
    if (params && typeof translation === 'string') {
      Object.keys(params).forEach((paramKey) => {
        translation = translation.replaceAll(
          new RegExp(`{{${paramKey}}}`, 'g'),
          params[paramKey] as string,
        );
      });
    }
    return translation;
  });

  return {
    i18n: {
      ns: vi.fn(() => mockT),
    },
    browserManager: {
      getMainWindow: vi.fn(() => ({
        broadcast: vi.fn(),
        loadUrl: vi.fn(),
        show: vi.fn(),
      })),
      showMainWindow: vi.fn(),
      retrieveByIdentifier: vi.fn(() => ({
        show: vi.fn(),
      })),
    },
    screenCaptureManager: {
      startSession: vi.fn(),
    },
    updaterManager: {
      checkForUpdates: vi.fn(),
      getUpdaterState: vi.fn(() => ({ stage: 'idle' })),
      installNow: vi.fn(),
      simulateUpdateAvailable: vi.fn(),
      simulateDownloadProgress: vi.fn(),
      simulateUpdateDownloaded: vi.fn(),
    },
    menuManager: {
      rebuildAppMenu: vi.fn(),
    },
    storeManager: {
      get: vi.fn(),
      openInEditor: vi.fn(),
      set: vi.fn(),
    },
  } as unknown as App;
};

describe('MacOSMenu', () => {
  let macOSMenu: MacOSMenu;
  let mockApp: App;

  beforeEach(() => {
    vi.clearAllMocks();
    mockApp = createMockApp();
    macOSMenu = new MacOSMenu(mockApp);
  });

  describe('buildAndSetAppMenu', () => {
    it('should build and set application menu', () => {
      const menu = macOSMenu.buildAndSetAppMenu();

      expect(Menu.buildFromTemplate).toHaveBeenCalled();
      expect(Menu.setApplicationMenu).toHaveBeenCalled();
      expect(app.dock!.setMenu).toHaveBeenCalled();
      expect(menu).toBeDefined();
    });

    it('should include developer menu when showDevItems is true', () => {
      macOSMenu.buildAndSetAppMenu({ showDevItems: true });

      expect(Menu.buildFromTemplate).toHaveBeenCalled();
      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const devMenu = template.find((item: any) => item.label === 'Development');
      expect(devMenu).toBeDefined();
    });

    it('should not include developer menu when showDevItems is false', () => {
      macOSMenu.buildAndSetAppMenu({ showDevItems: false });

      expect(Menu.buildFromTemplate).toHaveBeenCalled();
      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const devMenu = template.find((item: any) => item.label === 'Development');
      expect(devMenu).toBeUndefined();
    });

    it('should create menu with correct structure', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      expect(template).toBeInstanceOf(Array);
      expect(template.length).toBeGreaterThan(0);
    });
  });

  describe('buildContextMenu', () => {
    it('should build chat context menu', () => {
      const menu = macOSMenu.buildContextMenu('chat');

      expect(Menu.buildFromTemplate).toHaveBeenCalled();
      expect(menu).toBeDefined();
    });

    it('should build editor context menu', () => {
      const menu = macOSMenu.buildContextMenu('editor');

      expect(Menu.buildFromTemplate).toHaveBeenCalled();
      expect(menu).toBeDefined();
    });

    it('should build default context menu for unknown type', () => {
      const menu = macOSMenu.buildContextMenu('unknown');

      expect(Menu.buildFromTemplate).toHaveBeenCalled();
      expect(menu).toBeDefined();
    });

    it('should pass data to chat context menu', () => {
      const data = { selectionText: 'test selection', x: 100, y: 200 };
      macOSMenu.buildContextMenu('chat', data);

      expect(Menu.buildFromTemplate).toHaveBeenCalled();
    });
  });

  describe('image context menu', () => {
    it.each(['default', 'chat'])('copies the right-clicked image itself in the %s menu', (type) => {
      const imageData = {
        mediaType: 'image' as const,
        srcURL: 'https://example.com/a.png',
        x: 12,
        y: 34,
      };
      macOSMenu.buildContextMenu(type, imageData);

      const template = (Menu.buildFromTemplate as any).mock.calls.at(-1)[0];
      const copyImage = template.find((item: any) => item.label === 'Copy Image');
      expect(copyImage).toBeDefined();

      const copyImageAt = vi.fn();
      const win = { isDestroyed: () => false, webContents: { copyImageAt } };
      copyImage.click({}, win);

      expect(copyImageAt).toHaveBeenCalledWith(12, 34);
    });

    it('disables Copy Image when the image has no decoded contents', () => {
      macOSMenu.buildContextMenu('default', {
        hasImageContents: false,
        mediaType: 'image',
        srcURL: 'https://example.com/broken.png',
        x: 12,
        y: 34,
      });

      const template = (Menu.buildFromTemplate as any).mock.calls.at(-1)[0];
      const copyImage = template.find((item: any) => item.label === 'Copy Image');
      expect(copyImage.enabled).toBe(false);
    });
  });

  describe('buildTrayMenu', () => {
    it('should build tray menu', () => {
      const menu = macOSMenu.buildTrayMenu();

      expect(Menu.buildFromTemplate).toHaveBeenCalled();
      expect(menu).toBeDefined();
    });

    it('should include open and quit items in tray menu', () => {
      macOSMenu.buildTrayMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      expect(template.length).toBeGreaterThan(0);
      expect(template.some((item: any) => item.label?.includes('Open'))).toBe(true);
      expect(template.some((item: any) => item.label === 'Settings')).toBe(true);
      expect(template.some((item: any) => item.label === 'Quit')).toBe(true);
    });

    it('should include the mini toolbar action in the dock menu', () => {
      macOSMenu.buildAndSetAppMenu();

      const dockMenu = (app.dock!.setMenu as any).mock.calls[0][0];
      expect(dockMenu.template.some((item: any) => item.label === 'Quick Composer')).toBe(true);
    });

    it('should rebuild the dock menu with active topics and leave out system-provided items', () => {
      macOSMenu.updateDockMenu({
        activeTopics: [
          { status: 'running', subtitle: 'Researcher', title: 'Refactor auth', url: '/agent/a/t1' },
        ],
        agents: [{ id: 'a', title: 'Researcher', url: '/agent/a' }],
        pinned: [],
        recent: [],
      });

      const labels = (app.dock!.setMenu as any).mock.calls[0][0].template.map(
        (item: any) => item.label,
      );
      expect(labels.slice(0, 2)).toEqual(['Running', 'Refactor auth']);
      expect(labels).not.toContain('Recent Agents');
      expect(labels).not.toContain('Quit');
      expect(labels).not.toContain('Settings');
    });
  });

  describe('refresh', () => {
    it('should rebuild application menu', () => {
      macOSMenu.refresh();

      expect(Menu.buildFromTemplate).toHaveBeenCalled();
      expect(Menu.setApplicationMenu).toHaveBeenCalled();
    });

    it('should pass options to rebuild', () => {
      macOSMenu.refresh({ showDevItems: true });

      expect(Menu.buildFromTemplate).toHaveBeenCalled();
    });
  });

  describe('menu item click handlers', () => {
    it('should handle check for updates click', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const appMenu = template[0];
      const checkUpdatesItem = appMenu.submenu.find(
        (item: any) => item.label === 'Check for updates...',
      );

      expect(checkUpdatesItem).toBeDefined();
      checkUpdatesItem.click();
      expect(mockApp.updaterManager.checkForUpdates).toHaveBeenCalledWith({ manual: true });
    });

    // As Xcode's app menu opens Simulator: the computers home page is its own app inside LobeHub.
    it('opens LobeHub Remote from the app menu, right after Preferences', () => {
      vi.stubGlobal('process', {
        ...process,
        resourcesPath: '/Applications/LobeHub.app/Contents/Resources',
      });
      remoteApp.exists = true;
      remoteApp.opened = [];
      macOSMenu.buildAndSetAppMenu();

      const appMenu = (Menu.buildFromTemplate as any).mock.calls[0][0][0];
      const labels = appMenu.submenu.map((item: any) => item.label ?? item.type);
      const remote = appMenu.submenu.find((item: any) => item.label === 'Open LobeHub Remote');
      expect(labels.indexOf('Open LobeHub Remote')).toBe(labels.indexOf('Preferences...') + 1);
      remote.click();
      expect(remoteApp.opened).toEqual([
        ['/Applications/LobeHub.app/Contents/Helpers/LobeHub Remote.app'],
      ]);
      vi.unstubAllGlobals();
    });

    it('leaves LobeHub Remote out when this build does not carry it', () => {
      vi.stubGlobal('process', {
        ...process,
        resourcesPath: '/Applications/LobeHub.app/Contents/Resources',
      });
      remoteApp.exists = false;
      macOSMenu.buildAndSetAppMenu();

      const appMenu = (Menu.buildFromTemplate as any).mock.calls[0][0][0];
      expect(appMenu.submenu.some((item: any) => item.label === 'Open LobeHub Remote')).toBe(false);
      remoteApp.exists = true;
      vi.unstubAllGlobals();
    });

    it('should handle preferences click', async () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const appMenu = template[0];
      const preferencesItem = appMenu.submenu.find((item: any) => item.label === 'Preferences...');

      expect(preferencesItem).toBeDefined();
      await preferencesItem.click();
      expect(mockApp.browserManager.getMainWindow).toHaveBeenCalled();
      const mainWindow = (mockApp.browserManager.getMainWindow as any).mock.results[0].value;
      expect(mainWindow.show).toHaveBeenCalled();
      expect(mainWindow.broadcast).toHaveBeenCalledWith('createNewTab', { path: '/settings' });
    });

    it('should place New Window after New Tab in the File menu', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const fileMenu = template.find((item: any) => item.label === 'File');
      const labels = fileMenu.submenu.map((item: any) => item.label);
      const newWindowItem = fileMenu.submenu.find((item: any) => item.label === 'New Window');

      expect(labels.indexOf('New Window')).toBe(labels.indexOf('New Tab') + 1);
      expect(newWindowItem.accelerator).toBe('Shift+Command+N');

      newWindowItem.click(undefined, null);
      const mainWindow = (mockApp.browserManager.getMainWindow as any).mock.results.at(-1).value;
      expect(mainWindow.broadcast).toHaveBeenCalledWith('openNewWindow');
    });

    it('reopens the last closed tab from File > Reopen Closed Tab (Shift+Command+T)', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const fileMenu = template.find((item: any) => item.label === 'File');
      const reopenItem = fileMenu.submenu.find(
        (item: any) => item.accelerator === 'Shift+Command+T',
      );

      expect(reopenItem).toBeDefined();
      reopenItem.click(undefined, null);
      const mainWindow = (mockApp.browserManager.getMainWindow as any).mock.results.at(-1).value;
      expect(mainWindow.show).toHaveBeenCalled();
      expect(mainWindow.broadcast).toHaveBeenCalledWith('reopenClosedTab');
    });

    it('should handle visit website click', async () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const helpMenu = template.find((item: any) => item.label === 'Help');
      const visitWebsiteItem = helpMenu.submenu.find((item: any) => item.label === 'Open Website');

      expect(visitWebsiteItem).toBeDefined();
      await visitWebsiteItem.click();
      expect(shell.openExternal).toHaveBeenCalledWith('https://lobehub.com');
    });

    it('should handle github repo click', async () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const helpMenu = template.find((item: any) => item.label === 'Help');
      const githubItem = helpMenu.submenu.find((item: any) => item.label === 'GitHub Repository');

      expect(githubItem).toBeDefined();
      await githubItem.click();
      expect(shell.openExternal).toHaveBeenCalledWith('https://github.com/lobehub/lobehub');
    });

    it('should handle open logs directory click', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const helpMenu = template.find((item: any) => item.label === 'Help');
      const logsItem = helpMenu.submenu.find((item: any) => item.label === 'Open Logs Directory');

      expect(logsItem).toBeDefined();
      logsItem.click();
      expect(app.getPath).toHaveBeenCalledWith('logs');
      expect(shell.openPath).toHaveBeenCalledWith('/path/to/logs');
    });

    it('should handle tray open click', () => {
      macOSMenu.buildTrayMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const showItem = template.find((item: any) => item.label?.includes('Open'));

      expect(showItem).toBeDefined();
      showItem.click();
      expect(mockApp.browserManager.showMainWindow).toHaveBeenCalled();
    });
  });

  describe('menu accelerators', () => {
    it('should set correct accelerator for preferences', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const appMenu = template[0];
      const preferencesItem = appMenu.submenu.find((item: any) => item.label === 'Preferences...');

      expect(preferencesItem.accelerator).toBe('Command+,');
    });

    it('should not show a fixed accelerator for Quick Composer', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const fileMenu = template.find((item: any) => item.label === 'File');
      const quickComposerItem = fileMenu.submenu.find(
        (item: any) => item.label === 'Quick Composer',
      );

      expect(quickComposerItem).toBeDefined();
      expect(quickComposerItem.accelerator).toBeUndefined();
    });

    it('should use role for quit (accelerator handled by Electron)', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const appMenu = template[0];
      const quitItem = appMenu.submenu.find((item: any) => item.label === 'Quit');

      expect(quitItem.role).toBe('quit');
    });

    it('should use role for copy in edit menu (accelerator handled by Electron)', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const editMenu = template.find((item: any) => item.label === 'Edit');
      const copyItem = editMenu.submenu.find((item: any) => item.label === 'Copy');

      expect(copyItem.role).toBe('copy');
    });

    it('should set correct accelerators for history navigation', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const historyMenu = template.find(
        (item: any) => item.label === menuTranslations['history.title'],
      );

      const backItem = historyMenu.submenu.find((item: any) => item.label === 'Back');
      const forwardItem = historyMenu.submenu.find((item: any) => item.label === 'Forward');
      const homeItem = historyMenu.submenu.find((item: any) => item.label === 'Home');

      expect(backItem.accelerator).toBe('Command+[');
      expect(forwardItem.accelerator).toBe('Command+]');
      expect(homeItem.accelerator).toBe('Shift+Command+H');
    });
  });

  describe('developer menu items', () => {
    it('should include dev panel in developer menu', () => {
      macOSMenu.buildAndSetAppMenu({ showDevItems: true });

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const devMenu = template.find((item: any) => item.label === 'Development');
      const devPanelItem = devMenu.submenu.find((item: any) => item.label === 'Developer Panel');

      expect(devPanelItem).toBeDefined();
    });

    it('should handle dev panel click', () => {
      macOSMenu.buildAndSetAppMenu({ showDevItems: true });

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const devMenu = template.find((item: any) => item.label === 'Development');
      const devPanelItem = devMenu.submenu.find((item: any) => item.label === 'Developer Panel');

      devPanelItem.click();
      expect(mockApp.browserManager.retrieveByIdentifier).toHaveBeenCalledWith('devtools');
    });

    it('should handle refresh menu click', () => {
      macOSMenu.buildAndSetAppMenu({ showDevItems: true });

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const devMenu = template.find((item: any) => item.label === 'Development');
      const refreshMenuItem = devMenu.submenu.find((item: any) => item.label === 'Refresh Menu');

      refreshMenuItem.click();
      expect(mockApp.menuManager.rebuildAppMenu).toHaveBeenCalled();
    });

    it('should include updater simulation submenu', () => {
      macOSMenu.buildAndSetAppMenu({ showDevItems: true });

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const devMenu = template.find((item: any) => item.label === 'Development');
      const updaterMenu = devMenu.submenu.find((item: any) => item.label === 'Updater Simulation');

      expect(updaterMenu).toBeDefined();
      expect(updaterMenu.submenu).toBeInstanceOf(Array);
      expect(updaterMenu.submenu.length).toBeGreaterThan(0);
    });
  });

  describe('context menu templates', () => {
    it('should include copy and paste in chat context menu', () => {
      macOSMenu.buildContextMenu('chat');

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const copyItem = template.find((item: any) => item.role === 'copy');
      const pasteItem = template.find((item: any) => item.role === 'paste');

      expect(copyItem).toBeDefined();
      expect(pasteItem).toBeDefined();
    });

    it('should include cut in editor context menu but not in chat', () => {
      macOSMenu.buildContextMenu('editor');
      const editorTemplate = (Menu.buildFromTemplate as any).mock.calls[0][0];

      vi.clearAllMocks();

      macOSMenu.buildContextMenu('chat');
      const chatTemplate = (Menu.buildFromTemplate as any).mock.calls[0][0];

      const editorCutItem = editorTemplate.find((item: any) => item.role === 'cut');
      const chatCutItem = chatTemplate.find((item: any) => item.role === 'cut');

      expect(editorCutItem).toBeDefined();
      expect(chatCutItem).toBeUndefined();
    });

    it('should include delete in editor context menu', () => {
      macOSMenu.buildContextMenu('editor');

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const deleteItem = template.find((item: any) => item.role === 'delete');

      expect(deleteItem).toBeDefined();
    });
  });

  describe('menu roles', () => {
    it('should set window role for window menu', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const windowMenu = template.find((item: any) => item.label === 'Window');

      expect(windowMenu.role).toBe('windowMenu');
    });

    it('should set help role for help menu', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const helpMenu = template.find((item: any) => item.label === 'Help');

      expect(helpMenu.role).toBe('help');
    });

    it('should set services submenu in app menu', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const appMenu = template[0];
      const servicesItem = appMenu.submenu.find((item: any) => item.role === 'services');

      expect(servicesItem).toBeDefined();
      expect(servicesItem.label).toBe('Services');
    });
  });

  describe('i18n integration', () => {
    it('should use i18n for all menu labels', () => {
      macOSMenu.buildAndSetAppMenu();

      expect(mockApp.i18n.ns).toHaveBeenCalledWith('menu');
    });

    it('should pass app name to translations', () => {
      macOSMenu.buildAndSetAppMenu();

      const template = (Menu.buildFromTemplate as any).mock.calls[0][0];
      const appMenu = template[0];

      expect(app.getName).toHaveBeenCalled();
      expect(appMenu.label).toBe('LobeChat');
    });
  });
});
