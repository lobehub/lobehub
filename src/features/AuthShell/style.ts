import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

const phone = '@media (max-width: 575px)';

export const styles = stylex.create({
  innerContainerDark: {
    position: 'relative',
    overflow: 'hidden',
    borderWidth: { default: '1px', [phone]: 0 },
    borderStyle: { default: 'solid', [phone]: 'none' },
    borderColor: { default: cssVar.colorBorderSecondary, [phone]: 'currentcolor' },
    borderRadius: { default: cssVar.borderRadius, [phone]: 0 },
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },

  innerContainerLight: {
    position: 'relative',
    overflow: 'hidden',
    borderWidth: { default: '1px', [phone]: 0 },
    borderStyle: { default: 'solid', [phone]: 'none' },
    borderColor: { default: cssVar.colorBorder, [phone]: 'currentcolor' },
    borderRadius: { default: cssVar.borderRadius, [phone]: 0 },
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },

  /* The frame around the card is for a desktop window; a phone shows the card edge to edge. */
  outerContainer: {
    position: 'relative',
    padding: { default: '8px', [phone]: 0 },
  },
});
