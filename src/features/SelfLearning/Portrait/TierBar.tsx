'use client';

import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import { sx } from '@/styles/sx';

import type { TierCounts } from '../helpers';
import { portraitStyles as styles } from './styles';

/** 已养成 = 灰、有错 = 琥珀（老毛病实心、还不稳半透）、刚学 = 留白。 */
const TierBar = memo<{ counts: TierCounts; total: number }>(({ counts, total }) => {
  const denom = total || 1;
  const seg = (n: number, tone: 'segBad' | 'segOk' | 'segShaky', key: string) =>
    n > 0 ? <div key={key} {...sx(styles[tone], { width: `${(n / denom) * 100}%` })} /> : null;
  return (
    <div {...stylex.props(styles.bar)}>
      {seg(counts.stable, 'segOk', 'stable')}
      {seg(counts.shaky, 'segShaky', 'shaky')}
      {seg(counts.recurring, 'segBad', 'recurring')}
    </div>
  );
});

TierBar.displayName = 'ExpertiseTierBar';

export default TierBar;
