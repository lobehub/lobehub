import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const minimapStyles = stylex.create({
  container: {
    pointerEvents: 'none',
    position: 'absolute',
    zIndex: 1,
    insetBlockStart: '16px',
    insetBlockEnd: '120px',
    insetInlineEnd: '8px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'end',
    justifyContent: 'center',
  },
  hoverArea: {
    pointerEvents: 'auto',
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'end',
  },
  previewPanel: {
    pointerEvents: 'none',
    position: 'absolute',
    insetBlockStart: '50%',
    insetInlineEnd: 0,
    transformOrigin: '100% 50%',
    transform: 'translateY(-50%) scale(0.96)',
    overflow: 'hidden',
    display: 'flex',
    minWidth: '240px',
    maxWidth: '360px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '8px',
    opacity: 0,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow:
      '0 6px 16px 0 rgb(0 0 0 / 8%), 0 3px 6px -4px rgb(0 0 0 / 12%), 0 9px 28px 8px rgb(0 0 0 / 5%)',
    transition: `opacity ${cssVar.motionDurationMid} ease, transform ${cssVar.motionDurationMid} ease`,
  },
  previewPanelVisible: {
    pointerEvents: 'auto',
    transform: 'translateY(-50%) scale(1)',
    opacity: 1,
  },
  rail: {
    'scrollbarWidth': 'none',
    'overflowY': 'auto',
    'display': 'flex',
    'flexDirection': 'column',
    'gap': 0,
    'alignItems': 'end',
    'maxHeight': '50vh',
    'transition': `opacity ${cssVar.motionDurationMid} ease`,
    // Hide scrollbar for Chrome, Safari and Opera
    '::-webkit-scrollbar': {
      display: 'none',
    },
  },
  railFaded: {
    pointerEvents: 'none',
    opacity: 0,
  },
});

export const indicatorStyles = stylex.create({
  indicator: {
    cursor: 'pointer',
    flexShrink: 0,
    minWidth: '5px',
    height: '12px',
    paddingBlock: '5px',
  },
  indicatorContent: {
    width: '100%',
    height: '100%',
    borderRadius: '2px',
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  indicatorContentActive: {
    backgroundColor: cssVar.colorPrimary,
    backgroundImage: 'none',
  },
});

export const previewStyles = stylex.create({
  dash: {
    flexShrink: 0,
    height: '2px',
    borderRadius: '2px',
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  dashActive: {
    backgroundColor: cssVar.colorPrimary,
    backgroundImage: 'none',
  },
  item: {
    cursor: 'pointer',
    paddingBlock: '6px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderRadius: '6px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
    transition: `background-color ${cssVar.motionDurationFast} ease`,
  },
  // The item's :hover outranked this in the merged emotion class.
  itemActive: {
    color: { 'default': cssVar.colorPrimary, ':hover': cssVar.colorText },
  },
  label: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 1,
    fontSize: '13px',
    lineHeight: 1.4,
    textAlign: 'end',
    textOverflow: 'ellipsis',
    wordBreak: 'break-word',
  },
  labelActive: {
    fontWeight: 500,
    color: cssVar.colorPrimary,
  },
  list: {
    'scrollbarWidth': 'thin',
    'overflowY': 'auto',
    'maxHeight': '60vh',
    'paddingBlock': '4px',
    'paddingInline': '4px',
    '::-webkit-scrollbar': {
      width: '4px',
    },
    '::-webkit-scrollbar-thumb': {
      borderRadius: '2px',
      backgroundColor: cssVar.colorFillSecondary,
      backgroundImage: 'none',
    },
  },
});
