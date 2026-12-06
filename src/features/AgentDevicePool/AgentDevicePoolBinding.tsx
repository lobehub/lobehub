'use client';

import { Button, Flexbox, Select, Text } from '@lobehub/ui';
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
 * The devices a CLI agent may operate: every device it has access to, or only
 * the devices of one device pool. A pool is the whole scope — the agent cannot
 * reach any device outside it, for its own runs, share links and bot channels.
 */
const ALL_DEVICES = '__all__';

const AgentDevicePoolBinding = memo<{ agentId: string }>(({ agentId }) => {
  const { t } = useTranslation('setting');
  const { bind, bound, canManage, poolId, pools, saving } = useAgentDevicePool(agentId);
  const missing = poolId && !bound;

  return (
    <Flexbox gap={8}>
      <Select
        disabled={!canManage}
        loading={saving}
        style={{ minWidth: 0 }}
        value={poolId ?? ALL_DEVICES}
        variant={'filled'}
        options={[
          { label: t('devicePools.agent.scope.all'), value: ALL_DEVICES },
          ...pools.map((pool) => ({
            label: t('devicePools.agent.option', { count: pool.members.length, name: pool.name }),
            value: pool.id,
          })),
          ...(missing ? [{ label: t('devicePools.agent.missing'), value: poolId }] : []),
        ]}
        onChange={(value) => void bind(value === ALL_DEVICES ? null : (value as string))}
      />
      <Text fontSize={12} type={'secondary'}>
        {poolId
          ? t('devicePools.agent.scopeHint.pool')
          : pools.length === 0
            ? t('devicePools.agent.noPools')
            : t('devicePools.agent.scopeHint.all')}
      </Text>
    </Flexbox>
  );
});

AgentDevicePoolBinding.displayName = 'AgentDevicePoolBinding';

export default AgentDevicePoolBinding;
