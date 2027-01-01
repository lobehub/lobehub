import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const styles = stylex.create({
  // Search bar container
  searchBarContainer: {
    paddingBlock: '8px',
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
});
