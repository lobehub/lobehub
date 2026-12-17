import '../initialize';

import { ToastHost, TooltipGroup } from '@lobehub/ui';

import AppTheme from '@/layout/GlobalProvider/AppTheme';
import NextThemeProvider from '@/layout/GlobalProvider/NextThemeProvider';
import Locale from '@/layout/SPAGlobalProvider/Locale';
import StreamViewerPage from '@/routes/(stream)';

import { createSPARoot } from './runtime';

createSPARoot(document.getElementById('root')!).render(
  <NextThemeProvider>
    <Locale defaultLang={document.documentElement.lang || 'en-US'}>
      <AppTheme>
        <TooltipGroup layoutAnimation={false}>
          <StreamViewerPage />
        </TooltipGroup>
        <ToastHost />
      </AppTheme>
    </Locale>
  </NextThemeProvider>,
);
