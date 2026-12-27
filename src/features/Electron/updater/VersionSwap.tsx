import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type AnimationEvent, memo, useState } from 'react';

const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const REDUCED_MOTION = '@media (prefers-reduced-motion: reduce)';

const slideOut = stylex.keyframes({
  from: { opacity: 1, transform: 'translateY(0)' },
  to: { opacity: 0, transform: 'translateY(-100%)' },
});

const slideIn = stylex.keyframes({
  from: { opacity: 0, transform: 'translateY(100%)' },
  to: { opacity: 1, transform: 'translateY(0)' },
});

// A ring that leaves the container's edge and fades, with a slight lift on the way out.
const ripple = stylex.keyframes({
  '0%': {
    outlineColor: `color-mix(in srgb, ${cssVar.colorPrimary} 40%, transparent)`,
    outlineOffset: '0px',
    transform: 'scale(1)',
  },
  '30%': { transform: 'scale(1.02)' },
  '100%': { outlineColor: 'transparent', outlineOffset: '8px', transform: 'scale(1)' },
});

const styles = stylex.create({
  incoming: {
    animationDuration: '280ms',
    animationFillMode: 'both',
    animationName: {
      default: slideIn,
      [REDUCED_MOTION]: 'none',
    },
    animationTimingFunction: EASE,
  },
  item: {
    gridColumnStart: '1',
    gridRowStart: '1',
    whiteSpace: 'nowrap',
  },
  outgoing: {
    animationDuration: '280ms',
    animationFillMode: 'both',
    animationName: {
      default: slideOut,
      [REDUCED_MOTION]: 'none',
    },
    animationTimingFunction: EASE,
  },
  pulse: {
    animationDuration: '900ms',
    animationIterationCount: 2,
    animationName: {
      default: ripple,
      [REDUCED_MOTION]: 'none',
    },
    animationTimingFunction: EASE,
    outlineColor: 'transparent',
    outlineStyle: 'solid',
    outlineWidth: '2px',
  },
  slot: {
    display: 'inline-grid',
    overflow: 'hidden',
    verticalAlign: 'bottom',
  },
});

interface SwapTextProps {
  text: string;
}

/**
 * Text that rolls to its new value: the old one slides up and out while the new one comes in
 * from below. The outgoing copy is decorative and leaves once its animation ends.
 */
/** The text to show now and the one leaving, kept until its exit animation ends. */
export const useSwapText = (text: string) => {
  const [current, setCurrent] = useState(text);
  const [outgoing, setOutgoing] = useState<string | null>(null);

  if (text !== current) {
    setOutgoing(current);
    setCurrent(text);
  }

  return { current, onOutgoingEnd: () => setOutgoing(null), outgoing };
};

export const SwapText = memo<SwapTextProps>(({ text }) => {
  const { current, onOutgoingEnd, outgoing } = useSwapText(text);

  return (
    <span {...stylex.props(styles.slot)}>
      {outgoing !== null && (
        <span
          aria-hidden="true"
          key={`out:${outgoing}`}
          onAnimationEnd={onOutgoingEnd}
          {...stylex.props(styles.item, styles.outgoing)}
        >
          {outgoing}
        </span>
      )}
      <span key={current} {...stylex.props(styles.item, outgoing !== null && styles.incoming)}>
        {current}
      </span>
    </span>
  );
});

SwapText.displayName = 'SwapText';

/**
 * Reminder that the pending update was replaced by another version: the container plays a
 * ripple once the version changes from one value to another. The first update appearing, or
 * the toast clearing, is not a replacement.
 */
export const useSwapPulse = (version: string | null | undefined) => {
  const [seen, setSeen] = useState(version ?? null);
  const [pulsing, setPulsing] = useState(false);

  const next = version ?? null;
  if (next !== seen) {
    if (seen !== null && next !== null) setPulsing(true);
    setSeen(next);
  }

  const onAnimationEnd = (event: AnimationEvent<HTMLElement>) => {
    // The version text animates inside the container; only the container's own ripple ends it.
    if (event.target === event.currentTarget) setPulsing(false);
  };

  return {
    className: pulsing ? stylex.props(styles.pulse).className : undefined,
    onAnimationEnd,
  };
};
