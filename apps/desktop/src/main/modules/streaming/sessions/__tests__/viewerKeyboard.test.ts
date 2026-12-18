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
  it('takes the app shortcuts away while a viewer window is focused and gives them back after', () => {
    const { appMenu, current, deps, keyboard, viewerMenu } = setup();

    keyboard.claim(1);
    expect(current()).toBe(viewerMenu);
    expect(deps.suspendShortcuts).toHaveBeenCalledTimes(1);

    keyboard.release(1);
    expect(current()).toBe(appMenu);
    expect(deps.resumeShortcuts).toHaveBeenCalledTimes(1);
  });

  it('hands over between two viewer windows without restoring the viewer menu as the app menu', () => {
    const { appMenu, current, deps, keyboard, viewerMenu } = setup();

    keyboard.claim(1);
    keyboard.claim(2);
    expect(current()).toBe(viewerMenu);
    keyboard.release(1);
    expect(current()).toBe(viewerMenu);
    keyboard.release(2);
    expect(current()).toBe(appMenu);
    expect(deps.suspendShortcuts).toHaveBeenCalledTimes(1);
    expect(deps.resumeShortcuts).toHaveBeenCalledTimes(1);
  });

  it('ignores a release from a window that does not hold the keyboard', () => {
    const { current, deps, keyboard, viewerMenu } = setup();

    keyboard.release(1);
    keyboard.claim(1);
    keyboard.release(2);
    expect(current()).toBe(viewerMenu);
    expect(deps.resumeShortcuts).not.toHaveBeenCalled();
  });
});
