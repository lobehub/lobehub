'use client';

import { formatUsd } from '@lobechat/utils';
import { BarChart, ChartTooltipFrame, ChartTooltipRow } from '@lobehub/charts';
import { Block, cssVar, Divider, Flexbox, Segmented, Skeleton, Text } from '@lobehub/ui';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { AgentUsageBilling, AgentUsageStats } from '@/types/usage/usageRecord';
import { formatNumber, formatTokenNumber } from '@/utils/format';

const formatSpend = (usd: number) => `$${formatNumber(usd, 2)}`;

enum ShowType {
  Spend = 'spend',
  Token = 'token',
}

// Uncached input (dark) / cached input / output / cache write (light).
const COLORS = [
  cssVar.colorInfoActive,
  cssVar.colorInfo,
  cssVar.colorInfoHover,
  cssVar.colorInfoBorder,
];

interface UsageTrendChartProps {
  isLoading?: boolean;
  sources?: AgentUsageStats['sources'];
}

const UsageTrendChart = memo<UsageTrendChartProps>(({ isLoading, sources }) => {
  const { t } = useTranslation('spend');
  const [type, setType] = useState<ShowType>(ShowType.Spend);

  const [selectedBilling, setBilling] = useState<AgentUsageBilling>('system');

  const hasBothSources = !!sources?.system && !!sources.subscription;
  const billing = hasBothSources
    ? selectedBilling
    : sources?.subscription
      ? 'subscription'
      : 'system';
  const buckets = sources?.[billing]?.buckets;
  const formatCost = billing === 'subscription' ? formatUsd : formatSpend;
  const inputKey = t('usageStats.chart.input');
  const cachedInputKey = t('usageStats.chart.cachedInput');
  const outputKey = t('usageStats.chart.output');
  const cacheWriteKey = t('usageStats.chart.cacheWrite');

  const chartData = useMemo(
    () =>
      (buckets ?? []).map((b) => ({
        [cacheWriteKey]: type === ShowType.Spend ? b.cacheWriteCost : b.cacheWriteTokens,
        [cachedInputKey]: type === ShowType.Spend ? b.cachedInputCost : b.cachedInputTokens,
        [inputKey]: type === ShowType.Spend ? b.inputCost : b.inputTokens,
        [outputKey]: type === ShowType.Spend ? b.outputCost : b.outputTokens,
        label: b.label,
      })),
    [buckets, type, inputKey, cachedInputKey, outputKey, cacheWriteKey],
  );

  const series = useMemo(
    () =>
      [inputKey, cachedInputKey, outputKey, cacheWriteKey]
        .map((key, index) => ({ color: COLORS[index], key }))
        .filter(({ key }) => chartData.some((item) => Number(item[key]) > 0)),
    [cacheWriteKey, cachedInputKey, chartData, inputKey, outputKey],
  );

  return (
    <Block gap={16} variant={'borderless'}>
      <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
        <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
          <Text fontSize={16} weight={500}>
            {t('usageStats.chart.title')}
          </Text>
          {hasBothSources && (
            <Segmented<AgentUsageBilling>
              size={'small'}
              value={billing}
              options={[
                { label: t('usageStats.chart.source.system'), value: 'system' },
                { label: t('usageStats.chart.source.subscription'), value: 'subscription' },
              ]}
              onChange={setBilling}
            />
          )}
        </Flexbox>
        <Segmented
          value={type}
          options={[
            {
              label: t('usageStats.chart.spend'),
              value: ShowType.Spend,
            },
            { label: t('usageStats.chart.tokens'), value: ShowType.Token },
          ]}
          onChange={(value) => setType(value as ShowType)}
        />
      </Flexbox>
      {isLoading ? (
        <Skeleton height={320} />
      ) : (
        <BarChart
          showLegend
          stack
          categories={series.map(({ key }) => key)}
          colors={series.map(({ color }) => color)}
          data={chartData}
          height={320}
          index={'label'}
          customTooltip={({ active, label, payload }) => {
            if (!active || !payload) return null;

            const visibleItems = payload.filter(
              ({ value }) => typeof value === 'number' && value > 0,
            );

            return (
              <ChartTooltipFrame>
                <Flexbox paddingBlock={8} paddingInline={16}>
                  <Text as={'p'} style={{ margin: 0 }}>
                    {label}
                  </Text>
                </Flexbox>
                {visibleItems.length > 0 && (
                  <>
                    <Divider />
                    <Flexbox gap={4} paddingBlock={8} paddingInline={16}>
                      {visibleItems.map(({ color, name, value }) => (
                        <ChartTooltipRow
                          color={color ?? COLORS[0]}
                          key={String(name)}
                          name={String(name ?? '')}
                          value={
                            type === ShowType.Spend
                              ? formatCost(value as number)
                              : formatTokenNumber(value as number)
                          }
                        />
                      ))}
                    </Flexbox>
                  </>
                )}
              </ChartTooltipFrame>
            );
          }}
          valueFormatter={(num: number) =>
            type === ShowType.Spend ? formatCost(num) : formatTokenNumber(num)
          }
        />
      )}
    </Block>
  );
});

export default UsageTrendChart;
