'use client';

import { Button, Flexbox, Segmented, Select, Text } from '@lobehub/ui';
import { ExternalLinkIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import { useAgentDevicePool } from './useAgentDevicePool';

/** The Device pools tab of the Devices settings page. */
export const DEVICE_POOLS_TAB_PATH = '/settings/devices?tab=pools';

export const ManageDevicePoolsButton = memo(() => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  return (
    <Button
      icon={ExternalLinkIcon}
      size={'small'}
      type={'text'}
      onClick={() => navigate(DEVICE_POOLS_TAB_PATH)}
    >
      {t('devicePools.agent.manage')}
    </Button>
  );
});

ManageDevicePoolsButton.displayName = 'ManageDevicePoolsButton';

/**
 * Where a CLI agent's own runs go: its one device (picked above), or a device
 * pool, where each run takes an online pool device. Share links and bot
 * channels keep the single device either way.
 */
const AgentDevicePoolBinding = memo<{ agentId: string }>(({ agentId }) => {
  const { t } = useTranslation('setting');
  const { bind, bound, canManage, poolId, pools, saving } = useAgentDevicePool(agentId);
  const mode = poolId ? 'pool' : 'device';
  const missing = poolId && !bound;

  return (
    <Flexbox gap={12}>
      <Segmented
        disabled={!canManage || saving}
        value={mode}
        options={[
          { label: t('devicePools.agent.mode.device'), value: 'device' },
          {
            disabled: pools.length === 0 && !poolId,
            label: t('devicePools.agent.mode.pool'),
            value: 'pool',
          },
        ]}
        onChange={(value) => {
          if (value === mode) return;
          void bind(value === 'pool' ? (pools[0]?.id ?? null) : null);
        }}
      />
      {mode === 'pool' ? (
        <>
          <Select
            disabled={!canManage}
            loading={saving}
            style={{ minWidth: 0 }}
            value={poolId}
            variant={'filled'}
            options={[
              ...pools.map((pool) => ({
                label: t('devicePools.agent.option', {
                  count: pool.members.length,
                  name: pool.name,
                }),
                value: pool.id,
              })),
              ...(missing ? [{ label: t('devicePools.agent.missing'), value: poolId }] : []),
            ]}
            onChange={(value) => void bind(value as string)}
          />
          <Text fontSize={12} type={'secondary'}>
            {t('devicePools.agent.poolHint')}
          </Text>
        </>
      ) : (
        <Text fontSize={12} type={'secondary'}>
          {pools.length === 0 ? t('devicePools.agent.noPools') : t('devicePools.agent.deviceHint')}
        </Text>
      )}
    </Flexbox>
  );
});

AgentDevicePoolBinding.displayName = 'AgentDevicePoolBinding';

export default AgentDevicePoolBinding;
