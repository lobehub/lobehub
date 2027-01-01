import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

import { socialTileMarker } from './markers.stylex';

export const styles = stylex.create({
  qrcode: {
    flex: 'none',
    padding: '6px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorWhite,
    backgroundImage: 'none',
  },
  socialGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    gap: '6px',
  },
  socialIcon: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  socialLabel: {
    overflow: 'hidden',

    maxWidth: '100%',

    fontSize: '12px',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  /** Both spans of a tile: `.tile:hover:not(:disabled) span` beats `.tileActive span`. */
  socialTileText: {
    color: {
      default: cssVar.colorTextSecondary,
      [stylex.when.ancestor(':hover:not(:disabled)', socialTileMarker)]: cssVar.colorText,
    },
  },
  socialTileTextActive: {
    color: {
      default: cssVar.colorPrimaryText,
      [stylex.when.ancestor(':hover:not(:disabled)', socialTileMarker)]: cssVar.colorText,
    },
  },
  socialPanel: {
    padding: densityTokens['--lobe-density-content-gap'],
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  socialPreview: {
    paddingBlock: '6px',
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusSM,

    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorText,
    wordBreak: 'break-all',
    whiteSpace: 'pre-wrap',

    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  socialTile: {
    cursor: { 'default': 'pointer', ':disabled': 'not-allowed' },

    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    alignItems: 'center',
    justifyContent: 'center',

    minWidth: 0,
    minHeight: '56px',
    padding: '6px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,

    font: 'inherit',

    opacity: { 'default': null, ':disabled': 0.45 },
    backgroundColor: {
      'default': 'transparent',
      ':hover:not(:disabled)': cssVar.colorFillTertiary,
    },
    backgroundImage: 'none',

    transition: `background 150ms ${cssVar.motionEaseOut}, border-color 150ms ${cssVar.motionEaseOut}`,

    outline: { 'default': null, ':focus-visible': `2px solid ${cssVar.colorPrimaryBorder}` },
    outlineOffset: { 'default': null, ':focus-visible': '-2px' },
  },
  socialTileActive: {
    borderColor: cssVar.colorPrimaryBorder,
    backgroundColor: {
      'default': cssVar.colorPrimaryBg,
      ':hover:not(:disabled)': cssVar.colorFillTertiary,
    },
  },
});
