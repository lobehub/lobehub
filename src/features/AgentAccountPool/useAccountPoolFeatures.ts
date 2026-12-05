'use client';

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
