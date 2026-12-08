'use client';

import { isAccountPoolRouted } from '@lobechat/heterogeneous-agents/quota';
import { useState } from 'react';

import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { agentQuotaSelectors, useAgentQuotaStore } from '@/store/agentQuota';

import { poolsForAgentType } from './agentPools';

/**
 * An agent's account pool binding: the pools of its type, the bound one, and
 * a way to change it. The binding is part of the agent's shared config, so
 * only those who manage the agent change it.
 */
export const useAgentAccountPool = (agentId: string) => {
  const [useFetchQuotaPools, refreshQuotaPools] = useAgentQuotaStore((s) => [
    s.useFetchQuotaPools,
    s.refreshQuotaPools,
  ]);
  const sync = useFetchQuotaPools();
  const allPools = useAgentQuotaStore(agentQuotaSelectors.pools);
  const agencyConfig = useAgentStore(agentByIdSelectors.getAgencyConfigById(agentId));
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const { canManageAgent } = useAgentManagementAccess(agentId);
  const [saving, setSaving] = useState(false);

  const { pools, provider } = poolsForAgentType(
    allPools,
    agencyConfig?.heterogeneousProvider?.type,
  );
  const poolId = agencyConfig?.accountPoolId ?? undefined;
  const bound = poolId ? allPools?.find((pool) => pool.id === poolId) : undefined;

  const bind = async (next: string | null) => {
    setSaving(true);
    try {
      await updateAgentConfigById(agentId, { agencyConfig: { accountPoolId: next } });
      // The pools list names the agents bound to each pool.
      await refreshQuotaPools().catch(() => {});
    } finally {
      setSaving(false);
    }
  };

  return {
    bind,
    /** The bound pool, when the list holds it (it may have been deleted). */
    bound,
    canManage: canManageAgent,
    loadError: sync.error,
    poolId,
    /** Bound, but the agent's env picks its own login: runs skip the pool. */
    poolSkipped: !!poolId && !isAccountPoolRouted(agencyConfig),
    pools,
    provider,
    saving,
  };
};
