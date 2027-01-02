import { Menu } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '../../App';
import { MenuManager } from '../MenuManager';

// Mock electron modules
vi.mock('electron', () => ({
  Menu: {
    buildFromTemplate: vi.fn(),
    getApplicationMenu: vi.fn(),
    setApplicationMenu: vi.fn(),
  },
}));

// Mock menu platform implementation
const mockBuildAndSetAppMenu = vi.fn();
const mockBuildContextMenu = vi.fn();
const mockBuildTrayMenu = vi.fn();
const mockRefresh = vi.fn();

vi.mock('@/menus', () => ({
  createMenuImpl: vi.fn(() => ({
    buildAndSetAppMenu: mockBuildAndSetAppMenu,
    buildContextMenu: mockBuildContextMenu,
    buildTrayMenu: mockBuildTrayMenu,
    refresh: mockRefresh,
  })),
}));

const { mockCloseNativeContextMenuPopup, mockPopupNativeContextMenu } = vi.hoisted(() => ({
  mockCloseNativeContextMenuPopup: vi.fn(),
  mockPopupNativeContextMenu: vi.fn(),
}));

vi.mock('../nativeContextMenu', () => ({
  closeNativeContextMenuPopup: mockCloseNativeContextMenuPopup,
  popupNativeContextMenu: mockPopupNativeContextMenu,
}));

describe('MenuManager', () => {
  let menuManager: MenuManager;
  let mockApp: App;
  let mockMenu: any;

  beforeEach(() => {
    vi.clearAllMocks();

    // Mock Menu instance
    mockMenu = {
      popup: vi.fn(),
      append: vi.fn(),
      insert: vi.fn(),
    };

    // Mock App
    mockApp = {} as unknown as App;

    // Setup mock returns
    mockBuildContextMenu.mockReturnValue(mockMenu);
    mockBuildTrayMenu.mockReturnValue(mockMenu);

    menuManager = new MenuManager(mockApp);
  });

  describe('constructor', () => {
    it('should create platform implementation', async () => {
      const { createMenuImpl } = await import('@/menus');
      expect(createMenuImpl).toHaveBeenCalledWith(mockApp);
    });
  });

  describe('initialize', () => {
    it('should initialize application menu without options', () => {
      menuManager.initialize();

      expect(mockBuildAndSetAppMenu).toHaveBeenCalledWith(undefined);
    });

    it('should initialize application menu with options', () => {
      const options = { showDevItems: true };

      menuManager.initialize(options);

      expect(mockBuildAndSetAppMenu).toHaveBeenCalledWith(options);
    });
  });

  describe('showContextMenu', () => {
    it('should build and show context menu', () => {
      const type = 'text-input';
      const data = { text: 'sample' };

      const result = menuManager.showContextMenu(type, data);

      expect(mockBuildContextMenu).toHaveBeenCalledWith(type, data);
      expect(mockMenu.popup).toHaveBeenCalled();
      expect(result).toEqual({ success: true });
    });

    it('binds the popup to the originating window when given', () => {
      const window = { id: 2 } as any;

      menuManager.showContextMenu('default', { mediaType: 'image' }, window);

      expect(mockMenu.popup).toHaveBeenCalledWith({ window });
    });

    it('should build context menu without data', () => {
      const type = 'simple-menu';

      const result = menuManager.showContextMenu(type);

      expect(mockBuildContextMenu).toHaveBeenCalledWith(type, undefined);
      expect(mockMenu.popup).toHaveBeenCalled();
      expect(result).toEqual({ success: true });
    });
  });

  describe('popupContextMenu', () => {
    it('delegates to popupNativeContextMenu with the params and window', async () => {
      const params = { items: [{ id: 'copy', label: 'Copy', type: 'normal' as const }] };
      const window = { isDestroyed: () => false } as any;
      mockPopupNativeContextMenu.mockResolvedValueOnce({ clickedId: 'copy' });

      const result = await menuManager.popupContextMenu(params, window);

      expect(mockPopupNativeContextMenu).toHaveBeenCalledWith(params, window);
      expect(result).toEqual({ clickedId: 'copy' });
    });

    it('forwards a null window through to popupNativeContextMenu', async () => {
      const params = { items: [] };
      mockPopupNativeContextMenu.mockResolvedValueOnce({ clickedId: null });

      const result = await menuManager.popupContextMenu(params, null);

      expect(mockPopupNativeContextMenu).toHaveBeenCalledWith(params, null);
      expect(result).toEqual({ clickedId: null });
    });
  });

  describe('closePopupContextMenu', () => {
    it('delegates to closeNativeContextMenuPopup and reports success', () => {
      const result = menuManager.closePopupContextMenu();

      expect(mockCloseNativeContextMenuPopup).toHaveBeenCalled();
      expect(result).toEqual({ success: true });
    });
  });

  describe('buildTrayMenu', () => {
    it('should build tray menu', () => {
      const result = menuManager.buildTrayMenu();

      expect(mockBuildTrayMenu).toHaveBeenCalled();
      expect(result).toBe(mockMenu);
    });
  });

  describe('refreshMenus', () => {
    it('leaves the menus alone until they are initialized', () => {
      expect(menuManager.refreshMenus()).toEqual({ success: true });
      expect(mockRefresh).not.toHaveBeenCalled();

      menuManager.initialize();
      menuManager.refreshMenus();
      expect(mockRefresh).toHaveBeenCalledTimes(1);
    });

    it('should refresh all menus without options', () => {
      menuManager.initialize();

      const result = menuManager.refreshMenus();

      expect(mockRefresh).toHaveBeenCalledWith(undefined);
      expect(result).toEqual({ success: true });
    });

    it('should refresh all menus with options', () => {
      const options = { showDevItems: false };
      menuManager.initialize();

      const result = menuManager.refreshMenus(options);

      expect(mockRefresh).toHaveBeenCalledWith(options);
      expect(result).toEqual({ success: true });
    });
  });

  describe('rebuildAppMenu', () => {
    it('should rebuild application menu without options', () => {
      const result = menuManager.rebuildAppMenu();

      expect(mockBuildAndSetAppMenu).toHaveBeenCalledWith(undefined);
      expect(result).toEqual({ success: true });
    });

    it('should rebuild application menu with options', () => {
      const options = { showDevItems: true };

      const result = menuManager.rebuildAppMenu(options);

      expect(mockBuildAndSetAppMenu).toHaveBeenCalledWith(options);
      expect(result).toEqual({ success: true });
    });
  });

  describe('application menu snapshot', () => {
    it('serializes the live application menu', () => {
      vi.mocked(Menu.getApplicationMenu).mockReturnValue({
        items: [
          {
            accelerator: null,
            checked: false,
            enabled: true,
            id: 'quit',
            label: 'Quit',
            type: 'normal',
            visible: true,
          },
        ],
      } as never);

      expect(menuManager.getAppMenu()).toEqual([
        { enabled: true, id: 'quit', label: 'Quit', type: 'normal' },
      ]);
    });

    it('returns an empty menu when the application menu is not ready', () => {
      vi.mocked(Menu.getApplicationMenu).mockReturnValue(null);

      expect(menuManager.getAppMenu()).toEqual([]);
    });

    it('invokes the item on the window that opened the menu', () => {
      const click = vi.fn();
      const window = { id: 1 };
      const contents = { id: 2 };
      vi.mocked(Menu.getApplicationMenu).mockReturnValue({
        getMenuItemById: (id: string) => (id === 'quit' ? { click, type: 'normal' } : null),
      } as never);

      expect(menuManager.invokeAppMenuItem('quit', window as never, contents as never)).toEqual({
        success: true,
      });
      expect(click).toHaveBeenCalledWith(undefined, window, contents);
    });

    it('does not activate submenu rows', () => {
      const click = vi.fn();
      vi.mocked(Menu.getApplicationMenu).mockReturnValue({
        getMenuItemById: () => ({ click, type: 'submenu' }),
      } as never);

      expect(menuManager.invokeAppMenuItem('file', null)).toEqual({ success: false });
      expect(click).not.toHaveBeenCalled();
    });
  });
});
