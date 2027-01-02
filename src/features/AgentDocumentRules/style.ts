import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

/**
 * The column grid shared by the header and the rows. In a narrow container the title takes a line
 * of its own and the controls wrap below it.
 */
export const ruleTableStyles = stylex.create({
  container: {
    containerType: 'inline-size',
    width: '100%',
  },
  grid: {
    alignItems: 'center',
    columnGap: '12px',
    display: 'grid',
    gridTemplateColumns: {
      'default': 'minmax(0, 1fr) 136px 148px 112px',
      '@container (max-width: 640px)': 'minmax(0, 1fr) minmax(0, 1fr)',
    },
    paddingInline: '12px',
    rowGap: '8px',
  },
  head: {
    color: cssVar.colorTextSecondary,
    fontSize: '12px',
    paddingBlock: '8px',
  },
  /** Names the cap where the header has no column for it. */
  narrowLabel: {
    color: cssVar.colorTextSecondary,
    display: { 'default': 'none', '@container (max-width: 640px)': 'block' },
    flex: 'none',
    fontSize: '12px',
  },
  row: {
    borderBlockStartColor: cssVar.colorFillSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
    paddingBlock: '8px',
  },
  title: {
    gridColumn: { 'default': null, '@container (max-width: 640px)': '1 / -1' },
    minWidth: 0,
  },
  wideOnly: {
    display: { 'default': null, '@container (max-width: 640px)': 'none' },
  },
});
