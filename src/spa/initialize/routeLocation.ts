type RouteLocationListener = (pathname: string) => void;

const routeLocationListeners = new Set<RouteLocationListener>();

export const isOnboardingPathname = (pathname: string) =>
  pathname === '/onboarding' || pathname.startsWith('/onboarding/');

/**
 * Lightweight zero-dependency event bus so `createAppRouter` can notify lazy
 * post-render subsystems (`postRender.ts`, `routePreload.ts`) of SPA
 * `PUSH`/`REPLACE` transitions without statically pulling them into the
 * first-screen entry bundle.
 */
export const subscribeRouteLocationChange = (listener: RouteLocationListener) => {
  routeLocationListeners.add(listener);
  return () => {
    routeLocationListeners.delete(listener);
  };
};

export const notifyRouteLocationChange = (pathname: string) => {
  for (const listener of routeLocationListeners) {
    listener(pathname);
  }
};
