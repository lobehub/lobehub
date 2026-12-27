import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

import { FULLSCREEN_NAV_KEY } from './routeKey';
import { useActiveNavKey } from './useActiveNavKey';

/** Whether the active route takes the whole window, hiding the nav panel. */
export const useIsFullscreenRoute = () => useActiveNavKey() === FULLSCREEN_NAV_KEY;

/**
 * The nav panel's on-screen state: the saved preference, except on a full
 * screen route, which hides the panel without changing that preference.
 */
export const useShowLeftPanel = () => {
  const showLeftPanel = useGlobalStore(systemStatusSelectors.showLeftPanel);
  const isFullscreenRoute = useIsFullscreenRoute();

  return showLeftPanel && !isFullscreenRoute;
};
