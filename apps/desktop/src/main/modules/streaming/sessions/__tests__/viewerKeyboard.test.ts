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
});
