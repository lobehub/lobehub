import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { fileListItemMarker } from './markers.stylex';

export const styles = stylex.create({
  /** Hidden until the row is hovered or its menu is open. */
  hover: {
    opacity: {
      'default': 0,
      ':is([data-popup-open])': 1,
      [stylex.when.ancestor(':hover', fileListItemMarker)]: 1,
    },
  },

  name: {
    overflow: 'hidden',
    flex: '1',
    minWidth: 0,
    marginInlineStart: '12px',
    color: cssVar.colorText,
    whiteSpace: 'nowrap',
  },

  nameContainer: {
    overflow: 'hidden',
    flex: '1',
    minWidth: 0,
  },
});
