import * as stylex from '@stylexjs/stylex';

/** The picture is 3:2 and never taller than the page, which also bounds the text around it. */
export const sheetSize = stylex.defineConsts({
  maxWidth: 'calc((100dvh - 120px) * 1.5)',
});
