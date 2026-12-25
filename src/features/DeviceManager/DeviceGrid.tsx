import { createStaticStyles, cx } from '@lobehub/ui';
import type { ReactNode } from 'react';

import { densityVars } from '@/styles/densityVars';

const styles = createStaticStyles(({ css }) => ({
  alignStart: css`
    align-items: start;
  `,
  // Cards carry their own frame, so the grid sits bare in its host. Columns
  // step by the host's own width — one on a phone, then two, three and four —
  // keeping every card at least ~270px wide. The settings Devices tab spans the
  // pane, so wide windows reach four columns.
  grid: css`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: ${densityVars.sectionGap};
    min-width: 0;

    @container device-grid (min-width: 560px) {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    @container device-grid (min-width: 880px) {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }

    @container device-grid (min-width: 1200px) {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  `,
  // Query container for the grid's column steps (a grid can't query itself).
  host: css`
    container: device-grid / inline-size;
    min-width: 0;
  `,
}));

interface DeviceGridProps {
  /** Keep cards at their natural height instead of stretching to the tallest sibling. */
  alignStart?: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * The device card grid — shared by the loaded list and its skeleton, so the
 * loading → loaded swap keeps every card in place.
 */
const DeviceGrid = ({ alignStart, children, className }: DeviceGridProps) => (
  <div className={styles.host}>
    <div className={cx(styles.grid, alignStart && styles.alignStart, className)}>{children}</div>
  </div>
);

export default DeviceGrid;
