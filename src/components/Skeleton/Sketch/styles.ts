import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

const travel = stylex.keyframes({
  '0%': { opacity: 0.6 },
  '25%': { opacity: 1 },
  '60%': { opacity: 0.6 },
  '100%': { opacity: 0.6 },
});

export const sketchStyles = stylex.create({
  block: {
    backgroundColor: cssVar.colorFillSecondary,
    flex: 'none',
  },
  fill: {
    fill: cssVar.colorFillSecondary,
  },
  /** Light passes through the parts in reading order; `--sketch-shift` carries it over a handover. */
  glow: (step: number) => ({
    animationDelay: `calc(var(--sketch-shift, 0ms) + ${step * 0.18}s)`,
    animationDuration: '2.4s',
    animationIterationCount: 'infinite',
    animationName: {
      'default': travel,
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    animationTimingFunction: 'ease-in-out',
  }),
});
