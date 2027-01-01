import type { DashboardItemLayout } from '@lobechat/types';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { CSSProperties } from 'react';

import { editCellMarker } from './markers.stylex';

/**
 * Cells read their placement from CSS variables (`--x`, `--y`, `--w`, `--h`) so
 * the narrow-screen fallback can drop them and stack cards in reading order.
 *
 * StyleX cannot read imported constants: the grid literals below mirror
 * `DASHBOARD_ROW_HEIGHT`, `DASHBOARD_GRID_COLUMNS`, `DASHBOARD_GRID_GAP` and
 * `DASHBOARD_STACKED_QUERY` in `../utils/layout`; change them together.
 */
export const gridStyles = stylex.create({
  cell: {
    gridColumnStart: { 'default': 'calc(var(--x) + 1)', '@media (max-width: 767px)': '1' },
    gridColumnEnd: { 'default': 'span var(--w)', '@media (max-width: 767px)': '-1' },
    gridRowStart: { 'default': 'calc(var(--y) + 1)', '@media (max-width: 767px)': 'auto' },
    gridRowEnd: 'span var(--h)',
    minWidth: 0,
    minHeight: 0,
  },
  cellDragging: {
    zIndex: 2,
    opacity: 0.85,
  },
  editCard: {
    outlineWidth: '1px',
    outlineStyle: 'dashed',
    outlineColor: cssVar.colorBorder,
    outlineOffset: '2px',
  },
  editCell: {
    position: 'relative',
  },
  grid: {
    display: 'grid',
    gridAutoRows: '72px',
    gridTemplateColumns: {
      'default': 'repeat(12, minmax(0, 1fr))',
      '@media (max-width: 767px)': 'minmax(0, 1fr)',
    },
    gap: '16px',
  },
  handle: {
    touchAction: 'none',
    cursor: { 'default': 'grab', ':active': 'grabbing' },
    flex: 'none',
    color: cssVar.colorTextTertiary,
  },
  resizeHandle: {
    touchAction: 'none',
    /* Stacked cards span the full width: the handle resizes height only. */
    cursor: { 'default': 'nwse-resize', '@media (max-width: 767px)': 'ns-resize' },
    position: 'absolute',
    zIndex: 1,
    insetBlockEnd: '2px',
    insetInlineEnd: '2px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    height: '20px',
    padding: 0,
    borderWidth: 'medium',
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: cssVar.borderRadiusSM,
    color: {
      'default': cssVar.colorTextTertiary,
      ':hover': cssVar.colorText,
      ':is([data-active="true"])': cssVar.colorText,
    },
    // The original scoped these reveals to the editable cell (`data-layout-cell`).
    opacity: {
      'default': 0.6,
      ':is([data-layout-cell] :focus-visible)': 1,
      ':is([data-layout-cell] [data-active="true"])': 1,
      [stylex.when.ancestor(':hover', editCellMarker)]: 1,
    },
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillSecondary,
      ':is([data-active="true"])': cssVar.colorFillSecondary,
    },
    backgroundImage: 'none',
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    transition: `opacity ${cssVar.motionDurationMid}`,
  },
});

/** Place a cell of `gridStyles.grid` at a resolved layout. */
export const cellStyle = (layout: DashboardItemLayout) =>
  ({ '--h': layout.h, '--w': layout.w, '--x': layout.x, '--y': layout.y }) as CSSProperties;
