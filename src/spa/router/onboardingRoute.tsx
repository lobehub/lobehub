import type { RouteObject } from 'react-router';
import { Outlet } from 'react-router';

import { isDesktop } from '@/const/version';
import { dynamicElement, dynamicLayout, ErrorBoundary } from '@/utils/router';

/**
 * Account onboarding (`users.onboarding`), shared by Web and Electron.
 * Electron enters it after its local `/desktop-onboarding` setup when the
 * signed-in account has not finished it.
 */
export const onboardingRoute: RouteObject = {
  children: [
    {
      element: dynamicElement(() => import('@/routes/onboarding'), 'Desktop > Onboarding'),
      index: true,
    },
  ],
  // On Web, OnboardingRouteLayout is a no-op `<Outlet />`, so wrapping it in
  // `dynamicLayout` only adds a serial chunk waterfall before `/onboarding` loads.
  element: isDesktop ? (
    dynamicLayout(() => import('@/routes/onboarding/_layout'), 'Desktop > Onboarding > Layout')
  ) : (
    <Outlet />
  ),
  errorElement: <ErrorBoundary />,
  path: '/onboarding',
};
