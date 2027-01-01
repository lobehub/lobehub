import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

/**
 * The user bubble. Several lines keep a block with the corner toward the sender
 * header pulled in; one line becomes a capsule. Inline padding stays the same in
 * both shapes (see useSingleLine).
 */
export const bubbleStyles = stylex.create({
  bubble: {
    paddingBlock: '8px',
    paddingInline: '16px',
    borderRadius: '16px',
    borderStartEndRadius: '4px',
    backgroundColor: cssVar.colorFillTertiary,
  },
  compact: {
    paddingBlock: '6px',
    paddingInline: '14px',
  },
  singleLine: {
    borderRadius: '999px',
    borderStartEndRadius: '999px',
  },
});
