'use client';

import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ZapIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { SelectorDimension } from '../selectorView';
import { SPEED_POSITIONS } from './dial';

/** A short surge as the spark shifts up a tier. */
const charge = stylex.keyframes({
  '0%': { transform: 'scale(0.7)', filter: 'drop-shadow(0 0 0 transparent)' },
  '45%': { transform: 'scale(1.35)', filter: `drop-shadow(0 0 6px ${cssVar.colorWarning})` },
  '100%': { transform: 'scale(1)', filter: `drop-shadow(0 0 2px ${cssVar.colorWarning})` },
});

const styles = stylex.create({
  spark: {
    display: 'inline-grid',
    placeItems: 'center',
    width: '26px',
    height: '26px',
    padding: 0,
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: { 'default': cssVar.colorBorder, ':hover': cssVar.colorTextQuaternary },
    borderRadius: '999px',
    color: { 'default': cssVar.colorTextQuaternary, ':hover': cssVar.colorTextSecondary },
    backgroundColor: 'transparent',
    cursor: 'pointer',
    transition: 'color 0.2s, border-color 0.2s, background-color 0.2s',
  },
  on: {
    borderStyle: 'solid',
    borderColor: { 'default': 'transparent', ':hover': 'transparent' },
    color: { 'default': cssVar.colorWarning, ':hover': cssVar.colorWarning },
    backgroundColor: `color-mix(in srgb, ${cssVar.colorWarning} 14%, transparent)`,
  },
  glyph: { display: 'inline-flex' },
  charging: {
    animationName: { 'default': charge, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '0.45s',
    animationTimingFunction: 'cubic-bezier(0.3, 1.4, 0.5, 1)',
  },
  /* Ultrafast: two bolts overlapping, the second nudged up and right. */
  bolts: { position: 'relative', display: 'inline-flex', width: '1.4em' },
  boltBack: {
    position: 'absolute',
    insetInlineStart: '0.38em',
    insetBlockStart: '-0.18em',
    opacity: 0.55,
  },
});

interface SpeedSparkProps {
  /** The speed shown, which runs ahead of `dimension.current` while a pick saves. */
  current: string;
  dimension: SelectorDimension;
  onPick: (value: string) => void;
}

/**
 * Speed as a spark beside the effort readout: each tap shifts up one tier and
 * wraps back to Normal. Only the tiers this model and account offer take part,
 * so Ultrafast never shows for an account that cannot use it.
 */
const SpeedSpark = memo<SpeedSparkProps>(({ current, dimension, onPick }) => {
  const { t } = useTranslation('chat');
  // Bumped on each shift up, so the surge replays.
  const [surge, setSurge] = useState(0);
  const offered = SPEED_POSITIONS.filter((value) =>
    dimension.options.some((option) => option.value === value && !option.disabled),
  );
  if (offered.length < 2) return null;

  // Default (inherit the CLI) sits on Normal here; see `SPEED_POSITIONS`.
  const index = Math.max(0, offered.indexOf(current as (typeof offered)[number]));
  const next = offered[(index + 1) % offered.length];
  const label = t(`heteroAgent.modelSelector.speed.${offered[index]}`);

  return (
    <Tooltip title={`${label} → ${t(`heteroAgent.modelSelector.speed.${next}`)}`}>
      <button
        aria-label={`${dimension.label}: ${label}`}
        type={'button'}
        {...stylex.props(styles.spark, index > 0 && styles.on)}
        onClick={() => {
          if (next !== 'normal') setSurge((count) => count + 1);
          onPick(next);
        }}
      >
        <span
          aria-hidden
          key={surge}
          {...stylex.props(styles.glyph, surge > 0 && index > 0 && styles.charging)}
        >
          {offered[index] === 'ultrafast' ? (
            <span {...stylex.props(styles.bolts)}>
              <Icon icon={ZapIcon} />
              <Icon icon={ZapIcon} {...stylex.props(styles.boltBack)} />
            </span>
          ) : (
            <Icon icon={ZapIcon} />
          )}
        </span>
      </button>
    </Tooltip>
  );
});

SpeedSpark.displayName = 'SpeedSpark';

export default SpeedSpark;
