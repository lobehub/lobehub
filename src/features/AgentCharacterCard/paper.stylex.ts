import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

/** Ink of the card. Without a picture it is part of the page, in the colours of the app. */
export const paper = stylex.defineVars({
  accent: cssVar.colorText,
  faint: cssVar.colorTextQuaternary,
  heading: cssVar.colorText,
  ink: cssVar.colorText,
  line: cssVar.colorBorder,
  outlineFocus: cssVar.colorBorder,
  outlineHover: cssVar.colorBorderSecondary,
  secondary: cssVar.colorTextSecondary,
  tag: cssVar.colorText,
  tagFill: cssVar.colorFillTertiary,
});
