import { useTheme } from 'next-themes';
import type { ComponentType, CSSProperties, ReactElement } from 'react';
import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { Outlet, useRouteError } from 'react-router';

import Loading from '@/components/Loading/BrandTextLoading';
import AuthShell from '@/features/AuthShell';
import { isChunkLoadError, notifyChunkError } from '@/utils/chunkError';
import { createPreloadableComponent } from '@/utils/preloadableLazy';

// Local helper on purpose: @/utils/router's dynamicElement would pull SPAGlobalProvider/global store into the auth bundle
const lazyElement = (importFn: () => Promise<{ default: ComponentType }>): ReactElement => {
  const LazyComponent = lazy(importFn);

  return <LazyComponent />;
};

const createPreloadableElement = (importFn: () => Promise<{ default: ComponentType }>) => {
  const { Component, preload } = createPreloadableComponent(importFn);

  return { element: <Component />, preload };
};

const signInRoute = createPreloadableElement(() => import('@/routes/auth/signin'));
const signUpRoute = createPreloadableElement(() => import('@/routes/auth/signup'));

/**
 * Cap how long `entry.auth.tsx` waits for the initial `/signin` or `/signup`
 * chunk before mounting React: fast networks resolve directly with zero
 * fallback flash (0 CLS), while slow networks render `<AuthShell>` plus the
 * compact placeholder instead of staying blank indefinitely.
 */
export const INITIAL_AUTH_PRELOAD_TIMEOUT_MS = 150;

export const preloadInitialAuthRoute = (): Promise<unknown> | undefined => {
  if (typeof window === 'undefined') return undefined;
  const { pathname } = window.location;
  if (pathname === '/signin') return signInRoute.preload();
  if (pathname === '/signup') return signUpRoute.preload();
  return undefined;
};

export const scheduleInitialAuthRender = (
  render: () => void,
  preloadPromise: Promise<unknown> | undefined,
  timeoutMs = INITIAL_AUTH_PRELOAD_TIMEOUT_MS,
) => {
  if (!preloadPromise) {
    render();
    return;
  }

  let rendered = false;

  const commit = () => {
    if (rendered) return;
    rendered = true;
    clearTimeout(timerId);
    render();
  };

  const timerId = setTimeout(commit, timeoutMs);
  void preloadPromise.then(commit, commit);
};

const buttonStyle: CSSProperties = {
  background: 'transparent',
  border: '1px solid currentcolor',
  borderRadius: 6,
  color: 'inherit',
  cursor: 'pointer',
  font: 'inherit',
  padding: '6px 16px',
};

// Renders outside AuthShell (no i18n provider), so plain elements and English copy only
const AuthErrorBoundary = () => {
  const error = useRouteError() as Error;
  const { resolvedTheme } = useTheme();

  if (typeof window !== 'undefined' && isChunkLoadError(error)) {
    notifyChunkError(error);
  }

  // index.auth.html paints the body black in dark mode before React mounts
  const isDark = resolvedTheme === 'dark';

  return (
    <div
      style={{
        alignItems: 'center',
        background: isDark ? '#000' : '#f8f8f8',
        color: isDark ? '#e6e6e6' : '#1a1a1a',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: 'sans-serif',
        gap: 16,
        justifyContent: 'center',
        minHeight: '100dvh',
        padding: 16,
      }}
    >
      <h2 style={{ margin: 0 }}>Something went wrong</h2>
      <div style={{ display: 'flex', gap: 12 }}>
        <button style={buttonStyle} type={'button'} onClick={() => window.location.reload()}>
          Retry
        </button>
        <button
          style={buttonStyle}
          type={'button'}
          onClick={() => {
            window.location.href = '/signin';
          }}
        >
          Back to sign in
        </button>
      </div>
    </div>
  );
};

export const authRoutes: RouteObject[] = [
  {
    children: [
      {
        element: signInRoute.element,
        path: 'signin',
      },
      {
        element: lazyElement(() => import('@/routes/auth/signin/[app]')),
        path: 'signin/:app',
      },
      {
        element: signUpRoute.element,
        path: 'signup',
      },
      {
        element: lazyElement(() => import('@/routes/auth/signup/[app]')),
        path: 'signup/:app',
      },
      {
        element: lazyElement(() => import('@/routes/auth/verify-email')),
        path: 'verify-email',
      },
      {
        element: lazyElement(() => import('@/routes/auth/reset-password')),
        path: 'reset-password',
      },
      {
        element: lazyElement(() => import('@/routes/auth/auth-error')),
        path: 'auth-error',
      },
      {
        element: lazyElement(() => import('@/routes/auth/market-auth-callback')),
        path: 'market-auth-callback',
      },
      {
        element: lazyElement(() => import('@/routes/auth/oauth/consent/[uid]')),
        path: 'oauth/consent/:uid',
      },
      {
        element: lazyElement(() => import('@/routes/auth/oauth/error')),
        path: 'oauth/error',
      },
      {
        element: lazyElement(() => import('@/routes/auth/oauth/device')),
        path: 'oauth/device',
      },
      {
        element: lazyElement(() => import('@/routes/auth/oauth/device/confirm')),
        path: 'oauth/device/confirm',
      },
      {
        element: lazyElement(() => import('@/routes/auth/oauth/device/success')),
        path: 'oauth/device/success',
      },
      {
        element: lazyElement(() => import('@/routes/auth/oauth/callback/success')),
        path: 'oauth/callback/success',
      },
      {
        element: lazyElement(() => import('@/routes/auth/oauth/callback/social')),
        path: 'oauth/callback/social',
      },
      {
        element: lazyElement(() => import('@/routes/auth/oauth/callback/error')),
        path: 'oauth/callback/error',
      },
    ],
    element: (
      <AuthShell>
        <Suspense fallback={<Loading debugId="AuthRoutes" fullScreen={false} />}>
          <Outlet />
        </Suspense>
      </AuthShell>
    ),
    errorElement: <AuthErrorBoundary />,
    path: '/',
  },
];
