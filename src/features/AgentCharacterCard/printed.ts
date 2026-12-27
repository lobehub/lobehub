import * as stylex from '@stylexjs/stylex';

import { paper } from './paper.stylex';

/**
 * With a picture it is a printed sheet: it keeps its paper and its ink in dark mode too, because
 * the drawing on it is an opaque image on that same paper.
 */
export const printed = stylex.createTheme(paper, {
  accent: '#cf5a1f',
  faint: 'rgb(34 38 42 / 38%)',
  heading: '#0f7b78',
  ink: '#22262a',
  line: '#22262a',
  outlineFocus: 'rgb(34 38 42 / 45%)',
  outlineHover: 'rgb(34 38 42 / 18%)',
  secondary: '#4d5a5c',
  // A tint of the accent: see-through ink turns grey on coloured paper.
  tag: '#a04214',
  tagFill: 'rgb(207 90 31 / 12%)',
});
