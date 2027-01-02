import { describe, expect, it, vi } from 'vitest';

import { createViewerKeyboard } from '../viewerKeyboard';

const setup = () => {
  const appMenu = { id: 'app' };
  const viewerMenu = { id: 'viewer' };
  let current: unknown = appMenu;
  const deps = {
    buildViewerMenu: vi.fn(() => viewerMenu),
    getMenu: () => current,
    resumeShortcuts: vi.fn(),
    setMenu: vi.fn((menu: unknown) => {
      current = menu;
    }),
    suspendShortcuts: vi.fn(),
  };
  return {
    appMenu,
    current: () => current,
    deps,
    keyboard: createViewerKeyboard(deps),
    viewerMenu,
  };
};

describe('createViewerKeyboard', () => {
  it('takes the app shortcuts away while a streaming viewer window is focused and gives them back after', () => {
    const { appMenu, current, deps, keyboard, viewerMenu } = setup();

    keyboard.setStreaming(1, true);
    keyboard.focus(1);
    expect(current()).toBe(viewerMenu);
    expect(deps.suspendShortcuts).toHaveBeenCalledTimes(1);

    keyboard.blur(1);
    expect(current()).toBe(appMenu);
    expect(deps.resumeShortcuts).toHaveBeenCalledTimes(1);
  });

  it('keeps the app shortcuts in a focused viewer window that is not streaming', () => {
    const { appMenu, current, deps, keyboard } = setup();

    keyboard.focus(1);
    expect(current()).toBe(appMenu);
    expect(deps.suspendShortcuts).not.toHaveBeenCalled();
  });

  it('takes the shortcuts once the focused window starts streaming and returns them when it stops', () => {
    const { appMenu, current, deps, keyboard, viewerMenu } = setup();

    keyboard.focus(1);
    keyboard.setStreaming(1, true);
    expect(current()).toBe(viewerMenu);

    keyboard.setStreaming(1, false);
    expect(current()).toBe(appMenu);
    expect(deps.suspendShortcuts).toHaveBeenCalledTimes(1);
    expect(deps.resumeShortcuts).toHaveBeenCalledTimes(1);
  });

  it('hands over between two streaming viewer windows without restoring the viewer menu as the app menu', () => {
    const { appMenu, current, deps, keyboard, viewerMenu } = setup();

    keyboard.setStreaming(1, true);
    keyboard.setStreaming(2, true);
    keyboard.focus(1);
    keyboard.focus(2);
    expect(current()).toBe(viewerMenu);
    keyboard.blur(1);
    expect(current()).toBe(viewerMenu);
    keyboard.blur(2);
    expect(current()).toBe(appMenu);
    expect(deps.suspendShortcuts).toHaveBeenCalledTimes(1);
    expect(deps.resumeShortcuts).toHaveBeenCalledTimes(1);
  });

  it('gives the shortcuts back when focus moves from a streaming window to one that is not', () => {
    const { appMenu, current, keyboard } = setup();

    keyboard.setStreaming(1, true);
    keyboard.focus(1);
    keyboard.focus(2);
    expect(current()).toBe(appMenu);
  });

  it('ignores a blur from a window that does not hold focus', () => {
    const { current, deps, keyboard, viewerMenu } = setup();

    keyboard.blur(1);
    keyboard.setStreaming(1, true);
    keyboard.focus(1);
    keyboard.blur(2);
    expect(current()).toBe(viewerMenu);
    expect(deps.resumeShortcuts).not.toHaveBeenCalled();
  });

  describe('system keys', () => {
    const setupSystemKeys = (allowed: () => boolean = () => true) => {
      const release = vi.fn();
      const takeSystemKeys = vi.fn(() => (allowed() ? { release } : null));
      const onSystemKeys = vi.fn();
      const { deps } = setup();
      const keyboard = createViewerKeyboard({ ...deps, onSystemKeys, takeSystemKeys });
      return { keyboard, onSystemKeys, release, takeSystemKeys };
    };

    it('takes the system keys (⌘Tab, ⌘Space) while a streaming window is focused and lets them go after', () => {
      const { keyboard, onSystemKeys, release, takeSystemKeys } = setupSystemKeys();

      keyboard.setStreaming(1, true);
      keyboard.focus(1);
      expect(takeSystemKeys).toHaveBeenCalledTimes(1);
      expect(onSystemKeys).toHaveBeenLastCalledWith(1, true);
      expect(release).not.toHaveBeenCalled();

      keyboard.blur(1);
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('tells the window the system keys stay with this Mac when they cannot be taken, and tries again on the next focus', () => {
      let allowed = false;
      const { keyboard, onSystemKeys, release, takeSystemKeys } = setupSystemKeys(() => allowed);

      keyboard.setStreaming(1, true);
      keyboard.focus(1);
      expect(onSystemKeys).toHaveBeenLastCalledWith(1, false);
      keyboard.blur(1);
      expect(release).not.toHaveBeenCalled();

      allowed = true;
      keyboard.focus(1);
      expect(takeSystemKeys).toHaveBeenCalledTimes(2);
      expect(onSystemKeys).toHaveBeenLastCalledWith(1, true);
    });

    it('keeps the system keys across two streaming windows and tells the newly focused one', () => {
      const { keyboard, onSystemKeys, release, takeSystemKeys } = setupSystemKeys();

      keyboard.setStreaming(1, true);
      keyboard.setStreaming(2, true);
      keyboard.focus(1);
      keyboard.focus(2);
      expect(takeSystemKeys).toHaveBeenCalledTimes(1);
      expect(onSystemKeys).toHaveBeenLastCalledWith(2, true);
      expect(release).not.toHaveBeenCalled();

      keyboard.close(2);
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('lets the system keys go when the focused window stops streaming', () => {
      const { keyboard, release } = setupSystemKeys();

      keyboard.focus(1);
      keyboard.setStreaming(1, true);
      keyboard.setStreaming(1, false);
      expect(release).toHaveBeenCalledTimes(1);
    });
  });
});
