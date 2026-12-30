import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const catalogStyles = stylex.create({
  frame: {
    alignSelf: 'center',
    display: 'flex',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-space4xl'],
    maxWidth: 880,
    minWidth: 0,
    width: { 'default': 'calc(100% - 16px)', '@media (max-width: 860px)': '100%' },
  },
  /** Inside a page that brings its own margins. */
  hosted: { gap: densityTokens['--lobe-density-space-xl'], width: '100%' },
  groupFrame: { gap: densityTokens['--lobe-density-space-xl'] },
  /** A page without the catalog header starts as far down as that header does. */
  pageTop: { paddingBlockStart: densityTokens['--lobe-density-space3xl'] },
  pageTopMobile: { paddingBlockStart: 4 },
  grid: {
    columnGap: densityTokens['--lobe-density-space3xl'],
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))',
    rowGap: densityTokens['--lobe-density-space2xs'],
  },
  section: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-space-base'],
    paddingBlockStart: densityTokens['--lobe-density-space-xl'],
  },
  sections: {
    display: 'flex',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-space3xl'],
  },
});
