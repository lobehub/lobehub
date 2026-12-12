'use client';

import { formatUsd } from '@lobechat/utils';
import { Block, Flexbox, Table, type TableColumn, Tag, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ModelIcon } from '@/components/LobeIcons';
import { AgentModelBreakdownTableSkeleton } from '@/components/Skeleton/AgentStatistics';
import { ICON_SIZE } from '@/const/iconSize';
import type { AgentUsageBilling, AgentUsageModelRow } from '@/types/usage/usageRecord';
import { formatNumber, formatUsageValue } from '@/utils/format';

interface ModelBreakdownProps {
  isLoading?: boolean;
  rows: AgentUsageModelRow[];
}

const ModelBreakdown = memo<ModelBreakdownProps>(({ rows, isLoading }) => {
  const { t } = useTranslation('spend');

  const columns: TableColumn<AgentUsageModelRow>[] = [
    {
      dataIndex: 'model',
      key: 'model',
      render: (model: string, record: AgentUsageModelRow) => (
        <Flexbox horizontal align={'center'} gap={8}>
          <ModelIcon model={model} size={ICON_SIZE.xl} />
          <Flexbox>
            <Text ellipsis>{model}</Text>
            <Text fontSize={12} type={'secondary'}>
              {record.provider}
            </Text>
          </Flexbox>
        </Flexbox>
      ),
      title: t('usageStats.breakdown.model'),
    },
    {
      dataIndex: 'billing',
      key: 'billing',
      render: (billing: AgentUsageBilling) => (
        <Tag size={'small'}>{t(`usageStats.billing.${billing}`)}</Tag>
      ),
      title: t('usageStats.breakdown.billing'),
    },
    {
      align: 'right',
      dataIndex: 'requests',
      key: 'requests',
      render: (value: number) => formatNumber(value),
      title: t('usageStats.breakdown.requests'),
    },
    {
      align: 'right',
      dataIndex: 'totalTokens',
      key: 'totalTokens',
      render: (value: number) => formatUsageValue(value),
      title: t('usageStats.breakdown.totalTokens'),
    },
    {
      align: 'right',
      dataIndex: 'cost',
      key: 'cost',
      render: (value: number, record: AgentUsageModelRow) => {
        if (record.unpriced && value === 0) return t('usageStats.unpriced');

        return record.billing === 'subscription' ? formatUsd(value) : `$${formatNumber(value, 2)}`;
      },
      title: t('usageStats.breakdown.cost'),
    },
  ];

  return (
    <Block gap={16} variant={'borderless'}>
      <Text fontSize={16} weight={500}>
        {t('usageStats.breakdown.title')}
      </Text>
      {/* Match the route skeleton while the initial model rows load. */}
      {isLoading && rows.length === 0 ? (
        <AgentModelBreakdownTableSkeleton />
      ) : (
        <Table<AgentUsageModelRow>
          columns={columns}
          dataSource={rows}
          loading={isLoading}
          pagination={false}
          rowKey={'id'}
          size={'middle'}
        />
      )}
    </Block>
  );
});

export default ModelBreakdown;
