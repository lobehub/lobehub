'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { sx } from '@/styles/sx';

import type { QuotaPace } from './quotaPace';

// Opening plays once per mount (the panel remounts its rows each time it opens):
// the bar fills to "now", the tick drops in, then the share burnt ahead of the
// clock spills past it. Reduced motion jumps straight to the end state.
const grow = stylex.keyframes({ from: { width: 0 } });
const drop = stylex.keyframes({ from: { transform: 'scaleY(0)' } });
const spill = stylex.keyframes({ from: { clipPath: 'inset(0 100% 0 0)' } });
const fadeIn = stylex.keyframes({ from: { opacity: 0 } });
// A refresh that added usage lights up the new share, then lets it settle.
const flash = stylex.keyframes({
  '0%': { clipPath: 'inset(0 100% 0 0)', opacity: 1 },
  '30%': { clipPath: 'inset(0 0 0 0)', opacity: 1 },
  '100%': { clipPath: 'inset(0 0 0 0)', opacity: 0 },
});
const rollIn = stylex.keyframes({ from: { opacity: 0, transform: 'translateY(60%)' } });

const styles = stylex.create({
  delta: {
    pointerEvents: 'none',
    position: 'absolute',
    insetBlock: 0,
    borderStartEndRadius: '999px',
    borderEndEndRadius: '999px',
    opacity: 0,
    backgroundColor: cssVar.colorWarning,
    backgroundImage: 'none',
    animationName: { 'default': flash, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '1100ms',
    animationTimingFunction: 'cubic-bezier(.2,.8,.2,1)',
  },
  fill: {
    position: 'absolute',
    insetBlock: 0,
    insetInlineStart: 0,
    borderRadius: '999px',
    backgroundColor: cssVar.colorTextTertiary,
    backgroundImage: 'none',
    animationName: { 'default': grow, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '480ms',
    animationDelay: '140ms',
    animationTimingFunction: 'cubic-bezier(.2,.8,.2,1)',
    animationFillMode: 'both',
  },
  fillExhausted: { backgroundColor: cssVar.colorTextQuaternary },
  fillWarning: { backgroundColor: cssVar.colorWarning },
  foot: {
    fontSize: '11px',
    color: cssVar.colorTextTertiary,
    fontVariantNumeric: 'tabular-nums',
    animationName: { 'default': fadeIn, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '200ms',
    animationDelay: '900ms',
    animationFillMode: 'both',
  },
  footPace: { color: cssVar.colorTextSecondary },
  label: { flex: '1', minWidth: 0, color: cssVar.colorTextSecondary },
  over: {
    position: 'absolute',
    insetBlock: 0,
    borderStartEndRadius: '999px',
    borderEndEndRadius: '999px',
    backgroundImage: `repeating-linear-gradient(-45deg, ${cssVar.colorWarning} 0 3px, color-mix(in srgb, ${cssVar.colorWarning} 55%, transparent) 3px 6px)`,
    animationName: { 'default': spill, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '420ms',
    animationDelay: '760ms',
    animationTimingFunction: 'cubic-bezier(.4,0,.2,1)',
    animationFillMode: 'both',
  },
  reset: {
    flex: 'none',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
  },
  roll: {
    display: 'inline-block',
    animationName: { 'default': rollIn, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '260ms',
    animationTimingFunction: 'cubic-bezier(.2,.8,.2,1)',
    animationFillMode: 'both',
  },
  row: { minWidth: 0 },
  // nothing to act on until reset → grey the whole row out
  rowExhausted: { opacity: 0.45 },
  tick: {
    position: 'absolute',
    insetBlock: '-4px',
    width: '2px',
    marginInlineStart: '-1px',
    borderRadius: '1px',
    backgroundColor: cssVar.colorText,
    backgroundImage: 'none',
    animationName: { 'default': drop, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '240ms',
    animationDelay: '580ms',
    animationTimingFunction: 'cubic-bezier(.34,1.56,.64,1)',
    animationFillMode: 'both',
  },
  track: {
    position: 'relative',
    height: '6px',
    borderRadius: '999px',
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  value: {
    flex: 'none',
    fontSize: '12px',
    overflow: 'hidden',
    fontWeight: 500,
    color: cssVar.colorText,
    fontVariantNumeric: 'tabular-nums',
  },
  valueWarning: { color: cssVar.colorWarningText },
});

/** A refresh that raised usage while the row is on screen: the share it added. */
const useUsageIncrease = (usedPercent: number) => {
  const previous = useRef<number | undefined>(undefined);
  const [increase, setIncrease] = useState<{ from: number; id: number } | null>(null);

  useEffect(() => {
    const from = previous.current;
    previous.current = usedPercent;
    if (from !== undefined && usedPercent > from) setIncrease({ from, id: Date.now() });
  }, [usedPercent]);

  return increase && increase.from < usedPercent ? increase : null;
};

export interface QuotaWindowRowProps {
  /** Window start and reset, already formatted for the foot line. */
  bounds?: [start: string, end: string];
  label: string;
  /** The panel's pace note, when it is about this window. */
  note?: ReactNode;
  pace: QuotaPace | null;
  resetShort?: string;
  /** Clamped 0–100. */
  usedPercent: number;
  warning: boolean;
}

/** One window: label · used · reset, then a bar with a tick at "now" in the window. */
const QuotaWindowRow = ({
  bounds,
  label,
  note,
  pace,
  resetShort,
  usedPercent,
  warning,
}: QuotaWindowRowProps) => {
  const { t } = useTranslation('chat');
  const increase = useUsageIncrease(usedPercent);
  const exhausted = usedPercent >= 100;
  const elapsed = pace ? Math.min(100, pace.elapsedPercent) : undefined;
  const overPace = elapsed !== undefined && !exhausted && usedPercent > elapsed;
  // The tick already says where the clock is; a fill burning ahead of it is hatched
  // instead of painted, so only high usage with no clock to compare stays solid.
  const solidWarning = warning && !overPace;
  const points = pace ? Math.round(pace.aheadBy) : 0;

  const paceLabel = (aheadBy: number) => {
    if (aheadBy > 0) return t('heteroAgent.quota.pace.ahead', { points: aheadBy });
    if (aheadBy < 0) return t('heteroAgent.quota.pace.under', { points: -aheadBy });
    return t('heteroAgent.quota.pace.even');
  };

  return (
    <Flexbox className={stylex.props(styles.row).className} gap={8}>
      <Flexbox className={stylex.props(exhausted && styles.rowExhausted).className} gap={6}>
        <Flexbox horizontal align={'baseline'} gap={8}>
          <Text ellipsis className={stylex.props(styles.label).className} style={{ fontSize: 12 }}>
            {label}
          </Text>
          <span {...stylex.props(styles.value, warning && !exhausted && styles.valueWarning)}>
            <span key={increase?.id} {...stylex.props(increase && styles.roll)}>
              {exhausted
                ? t('heteroAgent.quota.exhausted')
                : t('heteroAgent.quota.used', { percent: usedPercent })}
            </span>
          </span>
          {resetShort && <span {...stylex.props(styles.reset)}>{resetShort}</span>}
        </Flexbox>
        <div {...stylex.props(styles.track)}>
          <div
            data-quota-level={warning ? 'low' : 'normal'}
            style={{ width: `${usedPercent}%` }}
            className={
              stylex.props(
                styles.fill,
                exhausted && styles.fillExhausted,
                solidWarning && styles.fillWarning,
              ).className
            }
          />
          {overPace && (
            <div
              {...sx(styles.over, {
                insetInlineStart: `${elapsed}%`,
                width: `${usedPercent - elapsed}%`,
              })}
            />
          )}
          {increase && (
            <div
              key={increase.id}
              {...sx(styles.delta, {
                insetInlineStart: `${increase.from}%`,
                width: `${usedPercent - increase.from}%`,
              })}
            />
          )}
          {elapsed !== undefined && !exhausted && (
            <div {...sx(styles.tick, { insetInlineStart: `${elapsed}%` })} />
          )}
        </div>
        {pace?.forecast && bounds && (
          <Flexbox horizontal {...stylex.props(styles.foot)} justify={'space-between'}>
            <span>{bounds[0]}</span>
            <span {...stylex.props(styles.footPace)}>{paceLabel(points)}</span>
            <span>{bounds[1]}</span>
          </Flexbox>
        )}
      </Flexbox>
      {/* Outside the greyed-out window: it says when the limit comes back. */}
      {note}
    </Flexbox>
  );
};

export default QuotaWindowRow;
