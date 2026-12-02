'use client';

import { Flexbox } from '@lobehub/ui';
import { memo } from 'react';

import SubscriptionModeSwitch from '@/features/AgentAccountPool/SubscriptionModeSwitch';
import { useAgentAccountPool } from '@/features/AgentAccountPool/useAgentAccountPool';

/**
 * The agent's run mode inside the quota menu: its bound device's login, or a
 * subscription account pool of its type. Stays out of the way when the agent
 * type has no pool to choose and none is bound.
 */
const AccountPoolBinding = memo<{ agentId: string }>(({ agentId }) => {
  const { mode, poolId, pools, provider } = useAgentAccountPool(agentId);
  if (!provider || (pools.length === 0 && !poolId && mode !== 'pool')) return null;

  return (
    <Flexbox style={{ marginBlockEnd: 8 }}>
      <SubscriptionModeSwitch agentId={agentId} />
    </Flexbox>
  );
});

AccountPoolBinding.displayName = 'AccountPoolBinding';

export default AccountPoolBinding;
