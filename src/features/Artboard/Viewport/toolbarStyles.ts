import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

/** Where the board's toolbar floats, shared with the board while it loads. */
export const toolbarStyles = stylex.create({
  bar: {
    insetBlockEnd: 'calc(12px + env(safe-area-inset-bottom, 0px))',
    insetInlineStart: '50%',
    transform: 'translateX(-50%)',
    // Above the comment pins (7, drawn before it), below an open comment card (8).
    zIndex: 7,
  },
  // The bar's own fill hides the default, fainter line on a dark theme.
  divider: {
    backgroundColor: cssVar.colorBorder,
  },
});
