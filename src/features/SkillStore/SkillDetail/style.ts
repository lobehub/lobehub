import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { media } from '@lobehub/ui/stylex/media.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const agentListStyles = stylex.create({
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
