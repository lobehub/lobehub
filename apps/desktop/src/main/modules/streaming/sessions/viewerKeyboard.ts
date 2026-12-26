export interface ViewerKeyboardDeps<M> {
  buildViewerMenu: () => M;
  getMenu: () => M | null;
  resumeShortcuts: () => void;
  setMenu: (menu: M | null) => void;
  suspendShortcuts: () => void;
}

export interface ViewerKeyboard {
  blur: (windowId: number) => void;
  /** The window is gone: it neither holds focus nor streams any more. */
  close: (windowId: number) => void;
  focus: (windowId: number) => void;
  /** Whether the window's peer connection is up, so its keys belong to the stream. */
  setStreaming: (windowId: number, live: boolean) => void;
}

/**
 * While a viewer window that is streaming is focused, every key belongs to the streamed Mac: the
 * app menu is swapped for one that binds no shortcut and the global shortcuts are let go, so ⌘W or
 * ⌘Q reach the page (and the stream) instead of closing this window or quitting this app. A viewer
 * window that is connecting, or whose stream has ended, keeps the app shortcuts.
 */
export const createViewerKeyboard = <M>(deps: ViewerKeyboardDeps<M>): ViewerKeyboard => {
  let focused: number | undefined;
  const streaming = new Set<number>();
  let held = false;
  let appMenu: M | null = null;

  const update = () => {
    const hold = focused !== undefined && streaming.has(focused);
    if (hold === held) return;
    held = hold;
    if (hold) {
      appMenu = deps.getMenu();
      deps.setMenu(deps.buildViewerMenu());
      deps.suspendShortcuts();
    } else {
      deps.setMenu(appMenu);
      appMenu = null;
      deps.resumeShortcuts();
    }
  };

  const blur = (windowId: number) => {
    if (focused !== windowId) return;
    focused = undefined;
    update();
  };

  return {
    blur,
    close(windowId: number) {
      streaming.delete(windowId);
      blur(windowId);
    },
    focus(windowId: number) {
      focused = windowId;
      update();
    },
    setStreaming(windowId: number, live: boolean) {
      if (live) streaming.add(windowId);
      else streaming.delete(windowId);
      update();
    },
  };
};
