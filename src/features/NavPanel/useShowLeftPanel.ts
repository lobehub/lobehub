import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

import { FULLSCREEN_NAV_KEY } from './routeKey';
import { useActiveNavKey } from './useActiveNavKey';

/** Whether the active route takes the whole window, hiding the nav panel. */
export const useIsFullscreenRoute = () => useActiveNavKey() === FULLSCREEN_NAV_KEY;

/**
 * The nav panel's on-screen state: the active visibility (including any
 * temporary portal override), except on a full screen route, which hides the
 * panel without changing that preference.
 */
export const useShowLeftPanel = () => {
  const showLeftPanel = useGlobalStore(systemStatusSelectors.showLeftPanel);
  const isFullscreenRoute = useIsFullscreenRoute();

  return showLeftPanel && !isFullscreenRoute;
};

/**
 * True when the nav panel is temporarily reopened as a floating overlay while
 * a side portal holds it folded.
 */
export const useIsNavPanelOverlay = () => {
  const isOverlay = useGlobalStore(systemStatusSelectors.isNavPanelOverlay);
  const isFullscreenRoute = useIsFullscreenRoute();

  return isOverlay && !isFullscreenRoute;
};

/**
 * True when the nav panel occupies docked horizontal space in the main layout
 * (expanded and not floating as an overlay).
 */
export const useIsLeftPanelDocked = () => {
  const showLeftPanel = useShowLeftPanel();
  const isOverlay = useIsNavPanelOverlay();

  return showLeftPanel && !isOverlay;
};
