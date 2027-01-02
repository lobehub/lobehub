import '../initialize';

import { RouterProvider } from 'react-router/dom';

import BootErrorBoundary from '@/components/BootErrorBoundary';
import NextThemeProvider from '@/layout/GlobalProvider/NextThemeProvider';

import {
  authRoutes,
  preloadInitialAuthRoute,
  scheduleInitialAuthRender,
} from './router/authRouter.config';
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

// Preload `/signin` or `/signup` with a short timeout before the first React commit:
// fast loads paint the form directly (zero fallback CLS), while slow loads fall
// back to `<AuthShell>` + compact loading indicator instead of staying blank.
scheduleInitialAuthRender(render, preloadInitialAuthRoute());
