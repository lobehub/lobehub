import { useSyncExternalStore } from 'react';

export const PREVIEW_NARROW_MEDIA_QUERY = '(max-width: 819px)';

const getMediaQueryList = (): MediaQueryList | null => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia(PREVIEW_NARROW_MEDIA_QUERY);
};

const subscribe = (onStoreChange: () => void) => {
  const mql = getMediaQueryList();
  if (!mql) return () => {};
  mql.addEventListener('change', onStoreChange);
  return () => mql.removeEventListener('change', onStoreChange);
};

const getSnapshot = () => {
  const mql = getMediaQueryList();
  return mql ? !mql.matches : true;
};

const getServerSnapshot = () => true;

/**
 * Mirrors the CSS breakpoint in `styles.ts` / `TopicPreviewPane.tsx` so narrow
 * viewports unmount the preview pane instead of firing hidden tRPC queries.
 */
export const useIsPreviewViewportWide = (): boolean =>
  useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
