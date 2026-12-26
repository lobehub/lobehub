import * as stylex from '@stylexjs/stylex';

/**
 * Ink on the card. The card is a printed sheet: it keeps its paper and its ink in dark mode too,
 * because the drawing on it is an opaque image on that same paper.
 */
export const paper = stylex.defineConsts({
  accent: '#cf5a1f',
  faint: 'rgb(34 38 42 / 38%)',
  heading: '#0f7b78',
  ink: '#22262a',
  secondary: '#4d5a5c',
  serif: "'Songti SC', 'Noto Serif CJK SC', 'Noto Serif SC', Georgia, serif",
});
