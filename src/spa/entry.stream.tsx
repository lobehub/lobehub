import '@/styles/stylex.css';

import StreamWindowProvider, { applyStoredThemeColors } from '@/layout/StreamWindowProvider';
import { createStreamI18n } from '@/layout/StreamWindowProvider/i18n';
import StreamViewerPage from '@/routes/(stream)';

import { createSPARoot } from './runtime';

applyStoredThemeColors();

void createStreamI18n(document.documentElement.lang).then((i18n) => {
  createSPARoot(document.getElementById('root')!).render(
    <StreamWindowProvider i18n={i18n}>
      <StreamViewerPage />
    </StreamWindowProvider>,
  );
});
