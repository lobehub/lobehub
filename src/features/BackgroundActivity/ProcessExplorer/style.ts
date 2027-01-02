import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

import { processNodeMarker } from './markers.stylex';

const cardPadding = densityTokens['--lobe-density-card-padding'];

export const styles = stylex.create({
  body: {
    overflow: 'auto',
    flex: '1',
    minHeight: 0,
    paddingBlockStart: 0,
    paddingBlockEnd: '8px',
    paddingInline: '6px',
  },
  cells: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) 80px 88px 64px 32px',
    flex: '1',
    alignItems: 'center',
    minWidth: 0,
  },
  dot: {
    flex: 'none',
    width: '6px',
    height: '6px',
    borderRadius: '50%',
    backgroundColor: cssVar.colorWarning,
    backgroundImage: 'none',
  },
  header: {
    position: 'sticky',
    zIndex: 2,
    insetBlockStart: 0,
    height: '30px',
    marginBlockEnd: '4px',
    marginInline: '-6px',
    paddingInlineStart: '36px',
    paddingInlineEnd: '12px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    fontSize: '11.5px',
    color: cssVar.colorTextTertiary,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  headerPid: {
    textAlign: 'end',
  },
  hot: {
    fontWeight: 500,
    color: `${cssVar.colorWarning} !important`,
  },
  kind: {
    flex: 'none',
    color: cssVar.colorTextTertiary,
  },
  label: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  live: {
    display: 'inline-flex',
    gap: '6px',
    alignItems: 'center',
  },
  liveDot: {
    width: '6px',
    height: '6px',
    borderRadius: '50%',
    backgroundColor: cssVar.colorSuccess,
    backgroundImage: 'none',
  },
  name: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    minWidth: 0,
  },
  node: {
    cursor: 'default',
  },
  num: {
    fontSize: '12.5px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextSecondary,
    textAlign: 'end',
  },
  pid: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '11.5px',
    color: cssVar.colorTextTertiary,
    textAlign: 'end',
  },
  section: {
    fontSize: '11px',
    fontWeight: 600,
    color: cssVar.colorTextTertiary,
  },
  sort: {
    cursor: 'pointer',
    display: 'inline-flex',
    gap: '3px',
    alignItems: 'center',
    justifyContent: 'flex-end',
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    font: 'inherit',
    color: { 'default': 'inherit', ':hover': cssVar.colorTextSecondary },
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  // The sort button's :hover outranked this in the merged emotion class.
  sortActive: {
    fontWeight: 500,
    color: { 'default': cssVar.colorText, ':hover': cssVar.colorTextSecondary },
  },
  stat: {
    display: 'inline-flex',
    gap: '6px',
    alignItems: 'baseline',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
  },
  statValue: {
    fontSize: '13px',
    fontWeight: 500,
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorText,
  },
  status: {
    flex: 'none',
    height: '28px',
    paddingInline: cardPadding,
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    fontSize: '11.5px',
    color: cssVar.colorTextTertiary,
  },
  stop: {
    justifySelf: 'end',
    visibility: {
      default: 'hidden',
      [stylex.when.ancestor(':hover', processNodeMarker)]: 'visible',
      [stylex.when.ancestor(':is([aria-selected="true"])', processNodeMarker)]: 'visible',
      [stylex.when.ancestor(':focus-within', processNodeMarker)]: 'visible',
    },
  },
  sub: {
    flex: 'none',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
  },
  title: {
    flex: '1',
    paddingInlineEnd: '6px',
  },
  toolbar: {
    flex: 'none',
    height: '44px',
    paddingInlineStart: cardPadding,
    paddingInlineEnd: '12px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
});
