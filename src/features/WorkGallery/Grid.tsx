import * as stylex from '@stylexjs/stylex';
import { memo, type PropsWithChildren, type ReactNode } from 'react';

import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  // Every card spans two shared tracks: the day header and the card itself. The
  // header track collapses on rows where no day starts, and keeps the cards
  // aligned on rows where one does.
  cell: {
    display: 'grid',
    gridRowEnd: 'span 2',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gridTemplateRows: 'subgrid',
    minWidth: 0,
    paddingBlockEnd: densityTokens['--lobe-density-section-gap'],
  },
  cellCard: {
    gridRowStart: 2,
    minWidth: 0,
  },
  cellHeader: {
    gridRowStart: 1,
    minWidth: 0,
    paddingBlockStart: '8px',
  },
  // Columns follow the content area, not the window: the side panel can be
  // open, closed or resized.
  container: {
    containerType: 'inline-size',
    width: '100%',
  },
  grid: {
    columnGap: densityTokens['--lobe-density-section-gap'],
    display: 'grid',
    gridTemplateColumns: {
      'default': 'minmax(0, 1fr)',
      '@container (min-width: 580px)': 'repeat(2, minmax(0, 1fr))',
      '@container (min-width: 880px)': 'repeat(3, minmax(0, 1fr))',
      '@container (min-width: 1280px)': 'repeat(4, minmax(0, 1fr))',
    },
  },
});

/**
 * One continuous grid for every day, at most four cards a row. A day does not
 * start a new row, so a day with few Works leaves no empty columns behind it.
 */
export const WorkGalleryGrid = memo<PropsWithChildren>(({ children }) => (
  <div {...stylex.props(styles.container)}>
    <div {...stylex.props(styles.grid)}>{children}</div>
  </div>
));

WorkGalleryGrid.displayName = 'WorkGalleryGrid';

interface WorkGalleryCellProps extends PropsWithChildren {
  /** Shown above the card; pass it on the first card of a day. */
  header?: ReactNode;
}

export const WorkGalleryCell = memo<WorkGalleryCellProps>(({ children, header }) => (
  <div {...stylex.props(styles.cell)}>
    {header && <div {...stylex.props(styles.cellHeader)}>{header}</div>}
    <div {...stylex.props(styles.cellCard)}>{children}</div>
  </div>
));

WorkGalleryCell.displayName = 'WorkGalleryCell';
