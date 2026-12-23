'use client';

import { Flexbox } from '@lobehub/ui';
import { memo } from 'react';

import AsyncBoundary from '@/components/AsyncBoundary';

import StatsRow from './StatsRow';
import TokenActivity from './TokenActivity';
import { useAgentProfileStats } from './useAgentProfileStats';

/**
 * What the agent has done so far: lifetime tokens, delivered tasks, mean task time
 * and tokens, then a year of daily tokens. A failed read shows a retry instead of
 * zeros, which would be indistinguishable from an agent that never ran.
 */
const AgentProfileStats = memo<{ agentId: string }>(({ agentId }) => {
  const { data, error, isLoading, mutate } = useAgentProfileStats(agentId);

  return (
    <AsyncBoundary
      data={data}
      error={error}
      errorVariant={'block'}
      isLoading={isLoading}
      loading={
        <Flexbox gap={16}>
          <StatsRow loading />
          <TokenActivity loading />
        </Flexbox>
      }
      onRetry={() => mutate()}
    >
      <Flexbox gap={16}>
        <StatsRow stats={data} />
        <TokenActivity daily={data?.daily} />
      </Flexbox>
    </AsyncBoundary>
  );
});

AgentProfileStats.displayName = 'AgentProfileStats';

export default AgentProfileStats;
