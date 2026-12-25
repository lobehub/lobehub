import * as stylex from '@stylexjs/stylex';
import { memo, type PropsWithChildren } from 'react';

import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  // Columns follow the content area, not the window: the side panel can be
  // open, closed or resized.
  container: {
    containerType: 'inline-size',
    width: '100%',
  },
  grid: {
    display: 'grid',
    gap: densityTokens['--lobe-density-section-gap'],
    gridTemplateColumns: {
      'default': 'minmax(0, 1fr)',
      '@container (min-width: 580px)': 'repeat(2, minmax(0, 1fr))',
      '@container (min-width: 880px)': 'repeat(3, minmax(0, 1fr))',
      '@container (min-width: 1280px)': 'repeat(4, minmax(0, 1fr))',
    },
  },
});

/** At most four cards a row, newest first, without a break between days. */
export const WorkGalleryGrid = memo<PropsWithChildren>(({ children }) => (
  <div {...stylex.props(styles.container)}>
    <div {...stylex.props(styles.grid)}>{children}</div>
  </div>
));

WorkGalleryGrid.displayName = 'WorkGalleryGrid';
