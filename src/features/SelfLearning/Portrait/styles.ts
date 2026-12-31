// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the row's last cell is whichever child renders last, picked with > :last-child; kept as written
import { createStaticStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { habitRowMarker } from './markers.stylex';

/**
 * 整页只有一种强调色，只标一件事：它做错的地方。
 * 「对 / 已养成 / 用上了」是默认态，不发信号；成长曲线用 success 色，和错点分开。
 */
export const portraitStyles = stylex.create({
  accent: {
    color: `${cssVar.colorWarning} !important`,
  },
  bar: {
    overflow: 'hidden',
    display: 'flex',
    width: '100%',
    height: '5px',
    borderRadius: '3px',
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  // The last cell of a profile row. Below 1100px portraitFallback.profileRow wraps it under
  // the bar and the word; the start alignment is repeated here because this class outranks it.
  profileCounts: {
    minWidth: 0,
    textAlign: { 'default': 'end', '@media (max-width: 1100px)': 'start' },
    whiteSpace: 'nowrap',
  },
  profileKey: {
    flex: 'none',
    width: '32px',
    fontFamily: cssVar.fontFamilyCode,
    whiteSpace: 'nowrap',
  },
  profileProgress: {
    width: '100%',
    minWidth: '120px',
  },
  profileRow: {
    display: 'grid',
    gridTemplateColumns: {
      'default': 'minmax(220px, 1.15fr) minmax(180px, 1fr) 84px minmax(220px, auto)',
      '@media (max-width: 1100px)': 'minmax(200px, 1fr) minmax(140px, 1fr) 84px',
    },
    gap: '20px',
    alignItems: 'center',

    paddingBlock: '14px',
    paddingInline: '18px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  profileTitle: {
    paddingBlockStart: '14px',
    paddingBlockEnd: '10px',
    paddingInline: '18px',
    fontSize: '12px',
  },
  dot: {
    display: 'inline-block',

    boxSizing: 'border-box',
    width: '7px',
    height: '7px',
    borderRadius: '50%',
  },
  dotBad: {
    backgroundColor: cssVar.colorWarning,
    backgroundImage: 'none',
  },
  dotNone: {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  dotOk: {
    backgroundColor: cssVar.colorTextQuaternary,
    backgroundImage: 'none',
  },
  groupHead: {
    paddingBlock: '8px',
    paddingInline: '14px',
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,

    font: 'inherit',

    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  previewTarget: {
    cursor: 'pointer',
    textAlign: 'start',
    borderRadius: { 'default': null, ':focus-visible': '4px' },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimaryBorder },
    outlineOffset: { 'default': null, ':focus-visible': '2px' },
  },
  viewAll: {
    fontSize: '12.5px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    whiteSpace: 'nowrap',
  },
  row: {
    paddingBlock: '10px',
    paddingInline: '14px',
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    // `border-block-end: none` on the last row resets the whole edge, not only its style.
    borderBlockEndWidth: { 'default': '1px', ':last-child': 'medium' },
    borderBlockEndStyle: { 'default': 'solid', ':last-child': 'none' },
    borderBlockEndColor: { 'default': cssVar.colorBorderSecondary, ':last-child': 'currentcolor' },

    font: 'inherit',

    backgroundColor: {
      'default': null,
      ':hover': cssVar.colorFillQuaternary,
      ':focus-within': cssVar.colorFillQuaternary,
    },
    backgroundImage: { 'default': null, ':hover': 'none', ':focus-within': 'none' },
  },
  segBad: {
    backgroundColor: cssVar.colorWarning,
    backgroundImage: 'none',
  },
  segOk: {
    backgroundColor: cssVar.colorTextQuaternary,
    backgroundImage: 'none',
  },
  segShaky: {
    opacity: 0.55,
    backgroundColor: cssVar.colorWarning,
    backgroundImage: 'none',
  },
  sentence: {
    fontSize: '22px',
    fontWeight: 700,
    lineHeight: 1.4,
    textWrap: 'balance',
  },
  // A habit row's controls show while the row (habitRowMarker) is hovered or holds focus.
  teach: {
    opacity: {
      default: 0,
      [stylex.when.ancestor(':hover', habitRowMarker)]: 1,
      [stylex.when.ancestor(':focus-within', habitRowMarker)]: 1,
    },
    transition: 'opacity 0.15s',
  },
});

/** Below 1100px the row's last cell wraps under the bar and the word. */
export const portraitFallback = createStaticStyles(({ css }) => ({
  profileRow: css`
    @media (width <= 1100px) {
      & > :last-child {
        grid-column: 2 / -1;
        text-align: start;
      }
    }
  `,
}));
