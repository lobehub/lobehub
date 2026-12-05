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
  const { data, error } = useClientDataSWR(['agentQuota.poolFeatures', scope], () =>
    agentQuotaService.getPoolFeatures(),
  );
  const enabled = data?.enabled === true;
  // Not answered yet (a cold cache), as opposed to answered "closed" or failed.
  const pending = data === undefined && !error;
  return { enabled, pending, reorder: enabled && data?.reorder === true };
};

/**
 * Whether the agent's runs are placed by an account pool in this scope: bound, not skipped by
 * its env, and pools open. A closed scope treats a persisted binding as no binding. While the
 * flags are still loading a bound agent stays routed, so device-only guards and effects (such as
 * waking a managed device, which costs money and cannot be undone) wait for the answer.
 */
export const useAccountPoolRouted = (agencyConfig: Parameters<typeof isAccountPoolRouted>[0]) => {
  const { enabled, pending } = useAccountPoolFeatures();
  return (enabled || pending) && isAccountPoolRouted(agencyConfig);
};

/**
 * Whether the agent is pool-bound and the flags have not answered yet: the run's placement is
 * not known, so a send waits for the answer instead of passing guards the settled state may show.
 */
export const useAccountPoolGatePending = (
  agencyConfig: Parameters<typeof isAccountPoolRouted>[0],
) => {
  const { pending } = useAccountPoolFeatures();
  return pending && isAccountPoolRouted(agencyConfig);
};
