import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

const COMPACT = ':is(html[data-density="compact"] *)';
const REDUCED_MOTION = '@media (prefers-reduced-motion: reduce)';

const refreshSpin = stylex.keyframes({
  to: {
    transform: 'rotate(360deg)',
  },
});

export const styles = stylex.create({
  card: {
    borderColor: { 'default': null, ':hover': `${cssVar.colorBorder} !important` },
  },
  compactRow: {
    justifyContent: 'flex-start',

    width: 'calc(100% + 16px)',
    height: 'auto',
    marginInline: '-8px',
    paddingBlock: { default: '6px', [COMPACT]: '4px' },
    paddingInline: '8px',
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: cssVar.borderRadius,

    textAlign: 'start',

    transition: `background ${cssVar.motionDurationFast}`,

    /* the selector mirrors base-ui's variantText hover rule so the row tint
       can outrank its brighter fill */
    backgroundColor: {
      'default': null,
      ':hover:not(:disabled, [aria-disabled="true"])': cssVar.colorFillQuaternary,
    },
    backgroundImage: {
      'default': null,
      ':hover:not(:disabled, [aria-disabled="true"])': 'none',
    },
  },
  compactTitle: {
    minWidth: 0,
  },
  /** Takes `SPIN_TURN_MS` from ./spinHold, which StyleX cannot read at build time. */
  refreshSpin: (duration: string) => ({
    animationName: { default: refreshSpin, [REDUCED_MOTION]: 'none' },
    animationDuration: { default: duration, [REDUCED_MOTION]: '0s' },
    animationTimingFunction: { default: 'linear', [REDUCED_MOTION]: 'ease' },
    animationIterationCount: { default: 'infinite', [REDUCED_MOTION]: 1 },

    /* Keep the "working" signal, drop the rotation. */
    opacity: { default: null, [REDUCED_MOTION]: 0.45 },
  }),
  subtitle: {
    color: cssVar.colorTextDescription,
  },
});
