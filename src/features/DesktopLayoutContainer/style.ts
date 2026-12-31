import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { isDesktop } from '@/const/version';

export const styles = stylex.create({
  // Inner container
  innerContainer: {
    position: 'relative',

    overflow: 'hidden',

    // 1px mirrors CONTAINER_BORDER_WIDTH in ./cssVariables (StyleX cannot read the import).
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: `var(--container-border-color, ${cssVar.colorBorder})`,
    borderRadius: `var(--container-border-radius, ${cssVar.borderRadius})`,
    borderEndEndRadius: `var(--container-border-bottom-right-radius, var(--container-border-radius, ${cssVar.borderRadius}))`,

    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },

  // Outer container
  outerContainer: {
    position: 'relative',

    overflow: 'hidden',

    paddingBlockStart: 'var(--container-padding-top, 8px)',
    paddingInlineStart: 'var(--container-padding-left, 8px)',
  },
  outerContainerDesktopBackground: {
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  outerContainerWebBackground: {
    backgroundColor: cssVar.colorBgLayout,
    backgroundImage: 'none',
  },
});

/** The outer container's background: transparent on desktop, the layout colour on the web. */
export const outerContainerBackground = isDesktop
  ? styles.outerContainerDesktopBackground
  : styles.outerContainerWebBackground;
