'use client';

import { isDevicePoolRouted } from '@lobechat/heterogeneous-agents';
import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import { isPoolRouted } from '@/helpers/poolRouting';
import { agentQuotaSelectors, useAgentQuotaStore } from '@/store/agentQuota';
import { devicePoolSelectors, useDevicePoolStore } from '@/store/devicePool';

/**
 * How a surface names where a pool-bound agent runs: its device pool, else its
 * account pool. `undefined` for an agent that runs on its own device.
 */
export const usePoolRoutedLabel = (agencyConfig: LobeAgentAgencyConfig | null | undefined) => {
  const { t } = useTranslation('setting');
  const routed = isPoolRouted(agencyConfig);
  const devicePoolId = isDevicePoolRouted(agencyConfig) ? agencyConfig?.devicePoolId : undefined;
  useDevicePoolStore((s) => s.useFetchDevicePools)(!!devicePoolId);
  const devicePool = useDevicePoolStore(devicePoolSelectors.pool(devicePoolId));
  // Loaded once the list is there: a pool missing from it then was deleted.
  const devicePoolsLoaded = useDevicePoolStore((s) => !!devicePoolSelectors.pools(s));
  const accountPoolId = routed && !devicePoolId ? agencyConfig?.accountPoolId : undefined;
  // The composer, task and project surfaces may mount before any settings page loaded the list.
  useAgentQuotaStore((s) => s.useFetchQuotaPools)(!!accountPoolId);
  const accountPoolsLoaded = useAgentQuotaStore((s) => !!agentQuotaSelectors.pools(s));
  const accountPool = useAgentQuotaStore((s) =>
    accountPoolId
      ? agentQuotaSelectors.pools(s)?.find((pool) => pool.id === accountPoolId)
      : undefined,
  );

  if (!routed) return;
  // While the list loads the pool is only unnamed; once loaded, a missing one was deleted.
  const nameOf = (pool: { name: string } | undefined, loaded: boolean) =>
    pool?.name ?? (loaded ? undefined : t('devicePools.chip.unnamed'));
  if (devicePoolId) {
    const name = nameOf(devicePool, devicePoolsLoaded);
    return {
      kind: 'device' as const,
      label: name ? t('devicePools.chip.device', { name }) : t('devicePools.agent.missing'),
      tip: t('devicePools.chip.deviceTip'),
    };
  }
  const name = nameOf(accountPool, accountPoolsLoaded);
  return {
    kind: 'account' as const,
    label: name ? t('devicePools.chip.account', { name }) : t('devicePools.chip.accountMissing'),
    tip: t('devicePools.chip.accountTip'),
  };
};
