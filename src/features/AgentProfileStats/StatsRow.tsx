'use client';

import type { AgentProfileStats } from '@lobechat/types';
import { formatDuration } from '@lobechat/utils';
import { Block, cssVar, Divider, Flexbox, Skeleton } from '@lobehub/ui';
import { Fragment, memo } from 'react';
import { useTranslation } from 'react-i18next';

import { formatIntergerNumber, formatShortenNumber } from '@/utils/format';

const EMPTY = '--';

/** The four lifetime figures, side by side and split by thin rules. */
const StatsRow = memo<{ loading?: boolean; stats?: AgentProfileStats }>(({ loading, stats }) => {
  const { t } = useTranslation('setting');

  const items = [
    {
      key: 'totalTokens',
      value: stats ? formatShortenNumber(stats.totalTokens) : EMPTY,
    },
    {
      key: 'deliveredTasks',
      value: stats ? formatIntergerNumber(stats.deliveredTasks) : EMPTY,
    },
    {
      key: 'medianDuration',
      value:
        stats?.medianDurationMs === null || stats?.medianDurationMs === undefined
          ? EMPTY
          : formatDuration(stats.medianDurationMs),
    },
    {
      key: 'avgTokens',
      value:
        stats?.avgTokens === null || stats?.avgTokens === undefined
          ? EMPTY
          : formatShortenNumber(stats.avgTokens),
    },
  ] as const;

  return (
    <Block paddingBlock={16} paddingInline={8} variant={'outlined'}>
      <Flexbox horizontal align={'center'} width={'100%'}>
        {items.map((item, index) => (
          <Fragment key={item.key}>
            {index > 0 && <Divider orientation={'vertical'} style={{ height: 32 }} />}
            <Flexbox align={'center'} flex={1} gap={4} style={{ minWidth: 0 }}>
              <div style={{ fontSize: 20, fontWeight: 600 }}>
                {loading ? <Skeleton height={28} width={56} /> : item.value}
              </div>
              <div
                style={{
                  color: cssVar.colorTextDescription,
                  fontSize: 12,
                  textAlign: 'center',
                }}
              >
                {t(`settingAgent.profile.stats.${item.key}`)}
              </div>
            </Flexbox>
          </Fragment>
        ))}
      </Flexbox>
    </Block>
  );
});

StatsRow.displayName = 'AgentProfileStatsRow';

export default StatsRow;
