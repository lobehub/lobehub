'use client';

import { formatUsd } from '@lobechat/utils';
import { Flexbox, Grid, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { AgentStatCardsSkeleton } from '@/components/Skeleton/AgentStatistics';
import StatisticCard from '@/components/StatisticCard';
import type { AgentUsageStats } from '@/types/usage/usageRecord';
import { formatNumber, formatUsageValue } from '@/utils/format';

import { getStatCardUsage, type UsageTokenSummary } from './statCardUsage';

interface StatCardsProps {
  isHeterogeneous?: boolean;
  isLoading?: boolean;
  rangeLabel: string;
  sources?: AgentUsageStats['sources'];
  summary: UsageTokenSummary;
}

const StatCards = memo<StatCardsProps>(
  ({ summary, sources, isHeterogeneous, isLoading, rangeLabel }) => {
    const { t } = useTranslation('spend');

    if (isLoading) return <AgentStatCardsSkeleton />;

    const { costs, tokensNotReported } = getStatCardUsage(summary, sources, isHeterogeneous);
    const rangeSuffix = ` · ${rangeLabel}`;

    return (
      <Grid gap={8} maxItemWidth={240} rows={costs.length + 1}>
        {costs.map(({ billing, cacheSavings, costNotReported, totalCost, unpricedRequests }) => {
          const isSystem = billing === 'system';
          const notes = [
            !isSystem && t('usageStats.cards.notCharged'),
            cacheSavings > 0 &&
              t('usageStats.cards.cacheSaved', {
                amount: isSystem ? `$${formatNumber(cacheSavings, 2)}` : formatUsd(cacheSavings),
              }),
            unpricedRequests > 0 &&
              t(
                isSystem
                  ? 'usageStats.cards.unpricedSystem'
                  : 'usageStats.cards.unpricedSubscription',
                { count: unpricedRequests },
              ),
          ].filter((note) => note !== false);

          return (
            <StatisticCard
              key={billing}
              statistic={{
                description: notes.length > 0 && (
                  <Flexbox gap={4}>
                    {notes.map((note) => (
                      <Text fontSize={12} key={note} type={'secondary'}>
                        {note}
                      </Text>
                    ))}
                  </Flexbox>
                ),
                value: costNotReported
                  ? t('usageStats.notReported')
                  : isSystem
                    ? `$${formatNumber(totalCost, 2)}`
                    : formatUsd(totalCost),
              }}
              title={
                t(isSystem ? 'usageStats.cards.systemCost' : 'usageStats.cards.subscriptionCost') +
                rangeSuffix
              }
            />
          );
        })}
        <StatisticCard
          title={t('usageStats.cards.token') + rangeSuffix}
          statistic={{
            description: !tokensNotReported && (
              <Flexbox gap={4}>
                <Text fontSize={12} type={'secondary'}>
                  {t('usageStats.cards.tokenDesc', {
                    input: formatUsageValue(summary.inputTokens),
                    output: formatUsageValue(summary.outputTokens),
                  })}
                </Text>
                <Text fontSize={12} type={'secondary'}>
                  {t('usageStats.cards.cacheDesc', {
                    rate: String(Math.round(summary.cacheHitRate * 100)),
                    read: formatUsageValue(summary.cacheReadTokens),
                  })}
                </Text>
              </Flexbox>
            ),
            value: tokensNotReported
              ? t('usageStats.notReported')
              : formatUsageValue(summary.totalTokens),
          }}
        />
      </Grid>
    );
  },
);

export default StatCards;
