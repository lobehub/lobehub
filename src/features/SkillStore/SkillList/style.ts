import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { media } from '@lobehub/ui/stylex/media.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const gridStyles = stylex.create({
  grid: {
    display: 'grid',
    gridTemplateColumns: {
      default: 'repeat(2, 1fr)',
      [media.sm]: '1fr',
    },
    rowGap: densityTokens['--lobe-density-content-gap'],
    columnGap: densityTokens['--lobe-density-content-gap'],
    paddingBlockEnd: densityTokens['--lobe-density-card-padding'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  // Borderless page rows (SkillListRow) carry their own padding and hover, so
  // they sit closer together, spaced like the Connectors page catalog.
  rows: {
    rowGap: '4px',
    columnGap: '32px',
    paddingInline: '4px',
  },
});

export const virtuosoGridStyles = stylex.create({
  item: {
    width: {
      default: 'calc(50% - 6px)',
      [media.sm]: '100%',
    },
  },
  list: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: densityTokens['--lobe-density-content-gap'],
    paddingBlockEnd: densityTokens['--lobe-density-card-padding'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
});

export const masonicGridStyles = stylex.create({
  list: {
    paddingBlockEnd: densityTokens['--lobe-density-card-padding'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
});

export const itemStyles = stylex.create({
  container: {
    position: 'relative',
    overflow: 'hidden',
    flex: '1',
    minWidth: 0,
  },
  description: {
    overflow: 'hidden',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  title: {
    overflow: 'hidden',
    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 500,
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});
