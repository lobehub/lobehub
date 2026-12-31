import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { isMacOSWithLargeWindowBorders } from '@/utils/platform';

export const styles = stylex.create({
  contentContainer: {
    overflow: 'auto',
  },

  // Inner container
  innerContainer: {
    position: 'relative',

    overflow: 'hidden',

    borderWidth: '1px',
    borderStyle: 'solid',

    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  // Inner container - dark mode
  innerContainerDark: {
    borderColor: cssVar.colorBorderSecondary,
  },
  // Inner container - light mode
  innerContainerLight: {
    borderColor: cssVar.colorBorder,
  },
  innerContainerRadius: {
    borderRadius: cssVar.borderRadius,
  },
  // Large macOS window borders round the window's top-right and bottom-left corners more.
  innerContainerRadiusLargeWindow: {
    borderTopLeftRadius: cssVar.borderRadius,
    borderTopRightRadius: '12px',
    borderBottomRightRadius: cssVar.borderRadius,
    borderBottomLeftRadius: '12px',
  },

  // Outer container
  outerContainer: {
    position: 'relative',
  },
});

/** Read once at module load, as the stylesheet it replaces did. */
export const innerContainerRadius = isMacOSWithLargeWindowBorders()
  ? styles.innerContainerRadiusLargeWindow
  : styles.innerContainerRadius;
