import * as stylex from '@stylexjs/stylex';

/**
 * Motion for content that arrives late or leaves (LOBE-UX-040): a critically damped spring,
 * sampled into a CSS `linear()` easing so StyleX can use it. It reaches 95% in about 250ms,
 * settles by 500ms and never overshoots, so rows below a growing height never bounce.
 * Matches motion's `{ type: 'spring', bounce: 0, visualDuration: 0.25 }`.
 */
export const motionTokens = stylex.defineConsts({
  springNoBounce:
    'linear(0, 0.079, 0.236, 0.403, 0.551, 0.671, 0.764, 0.833, 0.883, 0.919, 0.944, 0.962, 0.974, 0.983, 0.988, 0.992, 0.995, 0.997, 0.998, 0.998, 1)',
  springNoBounceDuration: '500ms',
});
