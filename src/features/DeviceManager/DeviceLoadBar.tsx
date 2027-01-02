'use client';

import { Flexbox, Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { GaugeIcon } from 'lucide-react';
import { memo } from 'react';

import { ICON_SIZE } from '@/const/iconSize';

import { formatPercent } from './DeviceHealth/format';
import { USAGE_COLOR } from './DeviceHealth/shared';
import { litSegments } from './DeviceHealth/UsageMeter';
import type { LoadHint } from './deviceLoadHint';

const CARD_LOAD_SEGMENTS = 10;

const styles = stylex.create({
  loadBar: {
    display: 'inline-flex',
    flex: 'none',
    flexDirection: 'row',
    gap: '2px',
    alignItems: 'center',
  },
  loadSegment: {
    width: '3px',
    height: '10px',
    borderRadius: '1.5px',
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  peakLabel: {
    minWidth: '32px',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: '16px',
    color: cssVar.colorTextTertiary,
    textAlign: 'end',
  },
});

export interface SingleLoadBarProps {
  hint: LoadHint;
  /** Show the busiest metric percentage beside the segmented bar (used in list view for quick scanning). */
  showPeak?: boolean;
  tooltip: string;
}

export const SingleLoadBar = memo<SingleLoadBarProps>(({ hint, showPeak, tooltip }) => {
  const peak = Math.max(...hint.readings.map((r) => r.value));
  const lit = litSegments(peak, CARD_LOAD_SEGMENTS);
  const color = USAGE_COLOR[hint.level];
  const iconColor = hint.level === 'normal' ? cssVar.colorTextTertiary : color;

  return (
    <Tooltip title={tooltip}>
      <Flexbox
        horizontal
        align={'center'}
        aria-label={tooltip}
        gap={6}
        role={'img'}
        style={{ flex: 'none' }}
      >
        <Icon icon={GaugeIcon} size={ICON_SIZE.xs} style={{ color: iconColor }} />
        <span {...stylex.props(styles.loadBar)}>
          {Array.from({ length: CARD_LOAD_SEGMENTS }, (_, i) => (
            <span
              className={stylex.props(styles.loadSegment).className}
              key={i}
              style={i < lit ? { background: color } : undefined}
            />
          ))}
        </span>
        {showPeak && <span {...stylex.props(styles.peakLabel)}>{formatPercent(peak)}</span>}
      </Flexbox>
    </Tooltip>
  );
});

SingleLoadBar.displayName = 'DeviceSingleLoadBar';
