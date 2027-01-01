import * as stylex from '@stylexjs/stylex';

/**
 * The film's colours, in order. SVG text cannot clip a CSS background, so the
 * effort dial paints the same stops as an SVG gradient.
 */
export const ROUTED_STOPS = ['#7a7aff', '#c86bff', '#ff7ab6', '#ffb86b', '#6be0ff', '#7a7aff'];

const drift = stylex.keyframes({ to: { backgroundPosition: '200% 50%' } });

/**
 * A value "Default" routes to, named instead of saying "Default": the name in a
 * slowly drifting iridescent film, which reads as "follows the CLI" without a
 * "(default)" suffix taking up the row.
 */
export const routedTextStyles = stylex.create({
  routed: {
    color: 'transparent',
    backgroundImage:
      'linear-gradient(100deg, #7a7aff, #c86bff, #ff7ab6, #ffb86b, #6be0ff, #7a7aff)',
    backgroundSize: '200% 100%',
    backgroundPosition: '0 50%',
    backgroundClip: 'text',
    animationName: { 'default': drift, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '6s',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
});
