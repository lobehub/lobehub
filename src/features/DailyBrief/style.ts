import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

import { briefCardMarker } from './markers.stylex';

export { briefCardMarker } from './markers.stylex';

export const styles = stylex.create({
  actionBtn: {
    borderColor: { 'default': null, ':hover': `${cssVar.colorBorder} !important` },
    backgroundColor: { 'default': null, ':hover': `${cssVar.colorFillQuaternary} !important` },
    backgroundImage: { 'default': null, ':hover': 'none !important' },
  },
  actionBtnPrimary: {
    width: 'auto !important',
    paddingInline: `${densityTokens['--lobe-density-content-gap']} !important`,
  },
  expandLink: {
    // lobe-ui's Button sets no inline border, so the style needs no !important to win.
    borderWidth: '1px !important',
    borderStyle: 'solid',
    borderColor: `${cssVar.colorFillTertiary} !important`,
    fontSize: '12px',
    color: cssVar.colorTextDescription,
  },
  resolvedTag: {
    fontSize: '13px',
    color: cssVar.colorTextQuaternary,
  },
  /** Merge with `briefCardMarker`, which `cardReveal` listens to. */
  card: {
    borderColor: { 'default': null, ':hover': `${cssVar.colorBorder} !important` },
  },
  /** The card's secondary actions (comment, view run): shown while it is hovered. */
  cardReveal: {
    opacity: {
      default: null,
      [stylex.when.ancestor(':not(:hover)', briefCardMarker)]: 0,
      [stylex.when.ancestor(':hover', briefCardMarker)]: 1,
    },
  },
  clickableHeader: {
    cursor: 'pointer',
  },
});
