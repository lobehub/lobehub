'use client';

import { useState } from 'react';

import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { devicePoolSelectors, useDevicePoolStore } from '@/store/devicePool';

/**
 * An agent's device pool binding: the scope's pools, the bound one, and a way
 * to change it. The binding is part of the agent's shared config, so only
 * those who manage the agent change it.
 */
export const useAgentDevicePool = (agentId: string) => {
  const [useFetchDevicePools, refreshDevicePools] = useDevicePoolStore((s) => [
    s.useFetchDevicePools,
    s.refreshDevicePools,
  ]);
  const sync = useFetchDevicePools();
  const pools = useDevicePoolStore(devicePoolSelectors.pools);
  const agencyConfig = useAgentStore(agentByIdSelectors.getAgencyConfigById(agentId));
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const { canManageAgent } = useAgentManagementAccess(agentId);
  const isHeterogeneous = useAgentStore(agentByIdSelectors.isAgentHeterogeneousById(agentId));
  const [saving, setSaving] = useState(false);

  const poolId = agencyConfig?.devicePoolId ?? undefined;
  const bound = poolId ? pools?.find((pool) => pool.id === poolId) : undefined;

  /**
   * Limit the agent to the pool `next`, or back to every device with `null`. A
   * CLI agent's pool runs on devices, so binding one also sets its device target.
   */
  const bind = async (next: string | null) => {
    setSaving(true);
    try {
      await updateAgentConfigById(agentId, {
        agencyConfig: next
          ? { devicePoolId: next, ...(isHeterogeneous && { executionTarget: 'device' as const }) }
          : { devicePoolId: null },
      });
      // The pools list names the agents bound to each pool.
      await refreshDevicePools().catch(() => {});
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
    pools: pools ?? [],
    saving,
  };
};

/**
 * Gateway ids of the devices an agent may operate while it is bound to a
 * device pool, so a device picker lists those only. `undefined` when the agent
 * has no pool (every device) or the pool is not loaded or was deleted (nothing
 * to limit by — the run itself fails for a deleted pool).
 */
export const useAgentDevicePoolDeviceIds = (agentId: string): Set<string> | undefined => {
  const useFetchDevicePools = useDevicePoolStore((s) => s.useFetchDevicePools);
  useFetchDevicePools();
  const pools = useDevicePoolStore(devicePoolSelectors.pools);
  const poolId = useAgentStore(agentByIdSelectors.getAgencyConfigById(agentId))?.devicePoolId;
  const pool = poolId ? pools?.find((p) => p.id === poolId) : undefined;
  if (!pool) return undefined;
  return new Set(pool.members.flatMap((m) => m.gatewayDeviceId ?? []));
};
