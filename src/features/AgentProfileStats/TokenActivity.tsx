'use client';

import type { AgentProfileStatsDay } from '@lobechat/types';
import { Heatmaps } from '@lobehub/charts';
import { Block, cssVar, Flexbox, Text } from '@lobehub/ui';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { formatShortenNumber } from '@/utils/format';

import { buildTokenHeatmap } from './buildTokenHeatmap';

const MONTH_KEYS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
] as const;

/** A year of the agent's daily tokens as a contribution-style grid. */
const TokenActivity = memo<{ daily?: AgentProfileStatsDay[]; loading?: boolean }>(
  ({ daily, loading }) => {
    const { t } = useTranslation(['setting', 'auth']);
    const data = useMemo(() => buildTokenHeatmap(daily ?? []), [daily]);
    const yearTotal = useMemo(
      () => (daily ?? []).reduce((sum, { tokens }) => sum + tokens, 0),
      [daily],
    );

    return (
      <Block gap={16} padding={20} variant={'outlined'}>
        <Flexbox horizontal align={'baseline'} gap={8} justify={'space-between'} wrap={'wrap'}>
          <Text fontSize={16} weight={500}>
            {t('settingAgent.profile.activity.title')}
          </Text>
          {!loading && (
            <Text style={{ color: cssVar.colorTextDescription }}>
              {t('settingAgent.profile.activity.total', { count: formatShortenNumber(yearTotal) })}
            </Text>
          )}
        </Flexbox>
        <Heatmaps
          hideTotalCount
          blockSize={12}
          data={data}
          loading={loading}
          maxLevel={4}
          style={{ alignSelf: 'center', maxWidth: '100%' }}
          customTooltip={(activity) =>
            t('settingAgent.profile.activity.tooltip', {
              count: formatShortenNumber(activity.count),
              date: activity.date,
            })
          }
          labels={{
            legend: {
              less: t('heatmaps.legend.less', { ns: 'auth' }),
              more: t('heatmaps.legend.more', { ns: 'auth' }),
            },
            months: MONTH_KEYS.map((key) => t(`heatmaps.months.${key}`, { ns: 'auth' })),
          }}
        />
      </Block>
    );
  },
);

TokenActivity.displayName = 'AgentProfileTokenActivity';

export default TokenActivity;
