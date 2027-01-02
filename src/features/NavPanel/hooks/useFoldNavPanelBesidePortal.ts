import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { useGlobalStore } from '@/store/global';

/**
 * Viewport width below which an open side Portal auto-folds the left nav panel
 * so the conversation column keeps enough reading room. At or above 1680px
 * (ultrawide / large desktop monitors) all three columns fit comfortably.
 */
export const NAV_PANEL_AUTO_FOLD_BREAKPOINT = 1680;
export const NAV_PANEL_AUTO_FOLD_MEDIA_QUERY = `(max-width: ${NAV_PANEL_AUTO_FOLD_BREAKPOINT - 1}px)`;

const getMediaQueryList = (): MediaQueryList | null => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia(NAV_PANEL_AUTO_FOLD_MEDIA_QUERY);
};

const subscribeViewport = (onStoreChange: () => void) => {
  const mql = getMediaQueryList();
  if (!mql) return () => {};
  mql.addEventListener('change', onStoreChange);
  return () => mql.removeEventListener('change', onStoreChange);
};

const getViewportSnapshot = () => {
  const mql = getMediaQueryList();
  if (mql) return mql.matches;
  if (typeof window !== 'undefined' && typeof window.innerWidth === 'number') {
    return window.innerWidth < NAV_PANEL_AUTO_FOLD_BREAKPOINT;
  }
  return false;
};

const getServerSnapshot = () => false;

export const useIsViewportBelowNavFoldThreshold = (): boolean =>
  useSyncExternalStore(subscribeViewport, getViewportSnapshot, getServerSnapshot);

/**
 * Auto-folds the left nav panel while a side Portal is open on viewports below
 * 1680px, without changing the user's persisted `showLeftPanel` preference.
 *
 * Closing the portal, widening the viewport past 1680px, or leaving the page
 * restores whatever state the user had before. Runs in `useLayoutEffect` so the
 * conversation never flashes squeezed on the first frame.
 */
export const useFoldNavPanelBesidePortal = (open: boolean) => {
  const setNavPanelFolded = useGlobalStore((s) => s.setNavPanelFolded);
  const isBelowThreshold = useIsViewportBelowNavFoldThreshold();
  const ownerRef = useRef<symbol | null>(null);
  const shouldFold = open && isBelowThreshold;

  useLayoutEffect(() => {
    if (!shouldFold) return;

    ownerRef.current ??= Symbol('portalFold');
    const owner = ownerRef.current;

    setNavPanelFolded(true, owner);
    return () => {
      setNavPanelFolded(false, owner);
    };
  }, [setNavPanelFolded, shouldFold]);
};
