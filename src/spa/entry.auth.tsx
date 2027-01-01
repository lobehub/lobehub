import '../initialize';

import { RouterProvider } from 'react-router/dom';

import BootErrorBoundary from '@/components/BootErrorBoundary';
import NextThemeProvider from '@/layout/GlobalProvider/NextThemeProvider';

import { authRoutes, preloadInitialAuthRoute } from './router/authRouter.config';
import { createSPABrowserRouter, createSPARoot } from './runtime';

const router = createSPABrowserRouter(authRoutes);

const render = () => {
  createSPARoot(document.getElementById('root')!).render(
    <BootErrorBoundary>
      <NextThemeProvider>
        <RouterProvider router={router} />
      </NextThemeProvider>
    </BootErrorBoundary>,
  );
};

// Preload `/signin` or `/signup` before the first React commit so the form paints
// directly without flashing a Suspense fallback (zero CLS) while keeping FormKit
// and better-auth out of the static entry chunk.
const initialRoutePreload = preloadInitialAuthRoute();
if (initialRoutePreload) {
  void initialRoutePreload.then(render, render);
} else {
  render();
}
