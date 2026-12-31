import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { treeItemMarker } from './markers.stylex';

export const styles = stylex.create({
  dragging: {
    willChange: 'transform',
    opacity: 0.5,
  },
  fileItemDragOver: {
    outlineWidth: '1px',
    outlineStyle: 'dashed',
    outlineColor: cssVar.colorPrimaryBorder,
    outlineOffset: '-2px',
    backgroundColor: cssVar.colorPrimaryBg,
    backgroundImage: 'none',
  },
  dropBefore: {
    boxShadow: `inset 0 2px 0 0 ${cssVar.colorPrimary}`,
  },
  dropAfter: {
    boxShadow: `inset 0 -2px 0 0 ${cssVar.colorPrimary}`,
  },
  /** Pair with `treeItemMarker` on the same row so its actions can reveal on hover. */
  treeItem: {
    cursor: 'pointer',
  },
  /**
   * A row action (`.hierarchy-node-actions`): hidden until the row is hovered,
   * the action holds keyboard focus, or its menu is open.
   */
  nodeActions: {
    opacity: {
      'default': 0,
      ':focus-within': 1,
      ':is([data-open="true"])': 1,
      [stylex.when.ancestor(':hover', treeItemMarker)]: 1,
    },
    transition: 'opacity 0.15s',
  },
});
