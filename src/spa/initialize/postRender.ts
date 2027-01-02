import { setPostRenderReady } from '../atoms/app';
import { startConnectorInitialization } from './connectors';
import { purgeLegacySWRCache } from './purgeLegacySWRCache';
import { isOnboardingPathname, subscribeRouteLocationChange } from './routeLocation';
import {
  notifyRoutePreloadLocationChange,
  shouldSkipRoutePreload,
  startRoutePreload,
} from './routePreload';
import { ensureBuiltinToolSurfaces } from './toolSurfaces';

type RequestIdleCallback = (callback: () => void, options?: { timeout?: number }) => number;

let postRenderStarted = false;
let postRenderIdleCompleted = false;
let builtinToolSurfacesPreloaded = false;

const maybePreloadBuiltinToolSurfaces = (pathname: string) => {
  if (
    builtinToolSurfacesPreloaded ||
    typeof window === 'undefined' ||
    shouldSkipRoutePreload(window) ||
    isOnboardingPathname(pathname)
  )
    return;

  builtinToolSurfacesPreloaded = true;
  void ensureBuiltinToolSurfaces().catch((error) => {
    console.error('[SPA Initialize] builtin tool surface preload failed', error);
  });
};

/**
 * Invoked from `createAppRouter`'s router subscription so SPA `PUSH`/`REPLACE`
 * transitions out of `/onboarding` (which do not fire `popstate`) resume idle
 * route preloading and run the deferred builtin-tool surface warmup once.
 */
export const notifyPostRenderLocationChange = (pathname: string) => {
  notifyRoutePreloadLocationChange(pathname);

  if (postRenderIdleCompleted) {
    maybePreloadBuiltinToolSurfaces(pathname);
  }
};

const scheduleAfterFirstPaint = (task: () => void) => {
  if (typeof window === 'undefined') {
    task();
    return;
  }

  const runWhenIdle = () => {
    const requestIdleCallback = (
      window as typeof window & {
        requestIdleCallback?: RequestIdleCallback;
      }
    ).requestIdleCallback;

    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(task, { timeout: 1500 });
      return;
    }

    window.setTimeout(task, 0);
  };

  if (typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(runWhenIdle);
    return;
  }

  runWhenIdle();
};

export const startPostRenderInitialization = () => {
  if (postRenderStarted) return;
  postRenderStarted = true;
  subscribeRouteLocationChange(notifyPostRenderLocationChange);

  scheduleAfterFirstPaint(() => {
    postRenderIdleCompleted = true;
    setPostRenderReady(true);

    if (typeof window !== 'undefined') {
      maybePreloadBuiltinToolSurfaces(window.location.pathname);
    }

    try {
      startConnectorInitialization();
    } catch (error) {
      console.error('[SPA Initialize] post-render initialization failed', error);
    }

    try {
      startRoutePreload();
    } catch (error) {
      console.error('[SPA Initialize] route preload initialization failed', error);
    }

    void purgeLegacySWRCache();
  });
};
