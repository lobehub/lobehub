import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

export const styles = stylex.create({
  empty: { color: cssVar.colorInfoText },
  filled: { color: cssVar.colorText },
  slot: {
    'paddingBlock': '1px',
    'paddingInline': '4px',
    'borderRadius': cssVar.borderRadiusXS,
    // A slot that wraps keeps its rounded background on every line.
    'boxDecorationBreak': 'clone',
    'backgroundColor': cssVar.colorInfoFillSecondary,
    // The app's yellow selection would cover the blue right when a slot asks to be filled.
    '::selection': {
      color: cssVar.colorBgContainer,
      backgroundColor: cssVar.colorInfoText,
    },
  },
});
