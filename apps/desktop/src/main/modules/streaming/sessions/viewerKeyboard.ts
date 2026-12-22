export interface ViewerKeyboardDeps<M> {
  buildViewerMenu: () => M;
  getMenu: () => M | null;
  resumeShortcuts: () => void;
  setMenu: (menu: M | null) => void;
  suspendShortcuts: () => void;
}

/**
 * While a viewer window is focused, every key belongs to the streamed Mac: the app menu is swapped
 * for one that binds no shortcut and the global shortcuts are let go, so ⌘W or ⌘Q reach the page
 * (and the stream) instead of closing this window or quitting this app.
 */
export const createViewerKeyboard = <M>(deps: ViewerKeyboardDeps<M>) => {
  let holder: number | undefined;
  let appMenu: M | null = null;

  return {
    claim(windowId: number) {
      if (holder === undefined) {
        appMenu = deps.getMenu();
        deps.setMenu(deps.buildViewerMenu());
        deps.suspendShortcuts();
      }
      holder = windowId;
    },
    release(windowId: number) {
      if (holder !== windowId) return;
      holder = undefined;
      deps.setMenu(appMenu);
      appMenu = null;
      deps.resumeShortcuts();
    },
  };
};

export type ViewerKeyboard = ReturnType<typeof createViewerKeyboard>;
