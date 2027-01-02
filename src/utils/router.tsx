'use client';

import { ConfigProvider, ThemeScope } from '@lobehub/ui';
import * as m from 'motion/react-m';
import { type ComponentType, type ReactElement, type ReactNode } from 'react';
import { memo, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { Navigate, Outlet, useRouteError } from 'react-router';

import BusinessGlobalProvider from '@/business/client/BusinessGlobalProvider';
import ErrorCapture from '@/components/Error';
import Loading from '@/components/Loading/BrandTextLoading';
import { useIsDark } from '@/hooks/useIsDark';
import SPAGlobalProvider from '@/layout/SPAGlobalProvider';
import AppLayer from '@/spa/AppLayer';
import { notifyPostRenderLocationChange } from '@/spa/initialize/postRender';
import { registerRoutePreloadLoader } from '@/spa/router/routePreloadRegistry';
import { createSPABrowserRouter } from '@/spa/runtime';
import { isChunkLoadError, notifyChunkError } from '@/utils/chunkError';

import { NavigatorRegistrar } from './NavigatorRegistrar';
import { createPreloadableComponent } from './preloadableLazy';

interface DynamicRouteOptions {
  fallback?: ReactNode;
  preloadId?: string;
}

/**
 * Helper function to create a dynamic page element directly for router configuration
 * This eliminates the need to define const for each component
 *
 * @example
 * // Instead of:
 * // const ChatPage = dynamicPage(() => import('./chat'));
 * // element: <ChatPage />
 *
 * // You can now use:
 * // element: dynamicElement(() => import('./chat'))
 */
export function dynamicElement<P = NonNullable<unknown>>(
  importFn: () => Promise<{ default: ComponentType<P> } | ComponentType<P>>,
  debugId?: string,
  options?: DynamicRouteOptions,
): ReactElement {
  const { Component, preload } = createPreloadableComponent(importFn);
  if (options?.preloadId) registerRoutePreloadLoader(options.preloadId, preload);

  // @ts-ignore
  return (
    <Suspense fallback={options?.fallback ?? <Loading debugId={debugId || 'dynamicElement'} />}>
      {/* @ts-ignore */}
      <Component {...({} as P)} />
    </Suspense>
  );
}

/**
 * Helper function to create a lazy-loaded layout element for router configuration.
 * Unlike dynamicElement (for pages), layouts use Outlet so children are rendered inside.
 */
export function dynamicLayout<P = NonNullable<unknown>>(
  importFn: () => Promise<{ default: ComponentType<P> } | ComponentType<P>>,
  debugId?: string,
  options?: DynamicRouteOptions,
): ReactElement {
  const { Component, preload } = createPreloadableComponent(importFn);
  if (options?.preloadId) registerRoutePreloadLoader(options.preloadId, preload);

  // @ts-ignore
  return (
    <Suspense fallback={options?.fallback ?? <Loading debugId={debugId || 'dynamicLayout'} />}>
      {/* @ts-ignore */}
      <Component {...({} as P)} />
    </Suspense>
  );
}

export interface ErrorBoundaryProps {
  /** Base path for "back home" on the error screen (defaults to `/`). */
  resetPath?: string;
}

export const ErrorBoundary = ({ resetPath }: ErrorBoundaryProps) => {
  const error = useRouteError() as Error;
  const isDark = useIsDark();
  const appearance = isDark ? 'dark' : 'light';

  if (typeof window !== 'undefined' && isChunkLoadError(error)) {
    notifyChunkError(error);
  }

  return (
    <ConfigProvider motion={m}>
      <ThemeScope appearance={appearance}>
        <ErrorCapture error={error} resetPath={resetPath} />
      </ThemeScope>
    </ConfigProvider>
  );
};

export interface CreateAppRouterOptions {
  basename?: string;
}

const RouterRoot = memo(() => (
  <SPAGlobalProvider>
    <BusinessGlobalProvider>
      <NavigatorRegistrar />
      <AppLayer>
        <Outlet />
      </AppLayer>
    </BusinessGlobalProvider>
  </SPAGlobalProvider>
));

RouterRoot.displayName = 'RouterRoot';

/**
 * Create a React Router data router with root error boundary.
 * Use with <RouterProvider router={router} />.
 *
 * @example
 * const router = createAppRouter(desktopRoutes, { basename: '/app' });
 * createRoot(document.getElementById('root')!).render(
 *   <RouterProvider router={router} />
 * );
 */
export function createAppRouter(routes: RouteObject[], options?: CreateAppRouterOptions) {
  const router = createSPABrowserRouter(
    [
      {
        children: routes,
        element: <RouterRoot />,
        errorElement: <ErrorBoundary />,
        path: '/',
      },
    ],
    { basename: options?.basename },
  );

  router.subscribe((state) => {
    notifyPostRenderLocationChange(state.location.pathname);
  });

  return router;
}

/**
 * Create a redirect element for use in route config
 * Replaces loader: () => redirect('/path') in declarative mode
 */
export function redirectElement(to: string): ReactElement {
  return <Navigate replace to={to} />;
}
