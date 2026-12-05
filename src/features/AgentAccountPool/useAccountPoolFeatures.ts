'use client';

import { isAccountPoolRouted } from '@lobechat/heterogeneous-agents/quota';

import { cacheScope } from '@/libs/replica';
import { useClientDataSWR } from '@/libs/swr';
import { agentQuotaService } from '@/services/agentQuota';

/**
 * The account pool features open to the current scope (personal or workspace), as the
 * server's feature flags decide. Everything is off until the server answers, so a gated
 * scope never flashes pool surfaces.
 */
export const useAccountPoolFeatures = () => {
  const scope = cacheScope.use();
  const { data } = useClientDataSWR(['agentQuota.poolFeatures', scope], () =>
    agentQuotaService.getPoolFeatures(),
  );
  const enabled = data?.enabled === true;
  return { enabled, reorder: enabled && data?.reorder === true };
};

/**
 * Whether the agent's runs are placed by an account pool in this scope: bound, not skipped by
 * its env, and pools open. A closed scope treats a persisted binding as no binding.
 */
export const useAccountPoolRouted = (agencyConfig: Parameters<typeof isAccountPoolRouted>[0]) => {
  const { enabled } = useAccountPoolFeatures();
  return enabled && isAccountPoolRouted(agencyConfig);
};
