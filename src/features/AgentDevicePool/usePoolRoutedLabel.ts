'use client';

import { isDevicePoolRouted } from '@lobechat/heterogeneous-agents';
import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import { agentQuotaSelectors, useAgentQuotaStore } from '@/store/agentQuota';
import { devicePoolSelectors, useDevicePoolStore } from '@/store/devicePool';

import { isPoolRouted } from './poolRouting';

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
  const accountPoolId = routed && !devicePoolId ? agencyConfig?.accountPoolId : undefined;
  // The composer, task and project surfaces may mount before any settings page loaded the list.
  useAgentQuotaStore((s) => s.useFetchQuotaPools)(!!accountPoolId);
  const accountPool = useAgentQuotaStore((s) =>
    accountPoolId
      ? agentQuotaSelectors.pools(s)?.find((pool) => pool.id === accountPoolId)
      : undefined,
  );

  if (!routed) return;
  const unnamed = t('devicePools.chip.unnamed');
  return devicePoolId
    ? {
        kind: 'device' as const,
        label: t('devicePools.chip.device', { name: devicePool?.name ?? unnamed }),
        tip: t('devicePools.chip.deviceTip'),
      }
    : {
        kind: 'account' as const,
        label: t('devicePools.chip.account', { name: accountPool?.name ?? unnamed }),
        tip: t('devicePools.chip.accountTip'),
      };
};
