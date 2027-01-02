export interface SystemKeys {
  release: () => void;
}

export interface ViewerKeyboardDeps<M> {
  buildViewerMenu: () => M;
  getMenu: () => M | null;
  /** Whether the focused streaming window `windowId` has the system keys, each time it gets the keys. */
  onSystemKeys?: (windowId: number, taken: boolean) => void;
  resumeShortcuts: () => void;
  setMenu: (menu: M | null) => void;
  suspendShortcuts: () => void;
  /**
   * Takes the keys macOS keeps for itself (⌘Tab, ⌘Space, Mission Control, screenshots) from the
   * system for this app; null when it is not allowed to. Absent where there is nothing to take.
   */
  takeSystemKeys?: () => SystemKeys | null;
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
 * window that is connecting, or whose stream has ended, keeps the app shortcuts. The shortcuts the
 * system handles before any app sees them (⌘Tab, ⌘Space) are taken from macOS as well, as Screen
 * Sharing does; without the permissions for that the window is told, so it can say so.
 */
export const createViewerKeyboard = <M>(deps: ViewerKeyboardDeps<M>): ViewerKeyboard => {
  let focused: number | undefined;
  const streaming = new Set<number>();
  /** The streaming window that holds the keys. */
  let holder: number | undefined;
  let appMenu: M | null = null;
  let systemKeys: SystemKeys | null = null;

  const update = () => {
    const next = focused !== undefined && streaming.has(focused) ? focused : undefined;
    if (next === holder) return;
    const wasHeld = holder !== undefined;
    holder = next;
    if (next === undefined) {
      deps.setMenu(appMenu);
      appMenu = null;
      deps.resumeShortcuts();
      systemKeys?.release();
      systemKeys = null;
      return;
    }
    if (!wasHeld) {
      appMenu = deps.getMenu();
      deps.setMenu(deps.buildViewerMenu());
      deps.suspendShortcuts();
      systemKeys = deps.takeSystemKeys?.() ?? null;
    }
    // Another streaming window taking focus keeps the same tap, but has its own notice to update.
    if (deps.takeSystemKeys) deps.onSystemKeys?.(next, systemKeys !== null);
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
