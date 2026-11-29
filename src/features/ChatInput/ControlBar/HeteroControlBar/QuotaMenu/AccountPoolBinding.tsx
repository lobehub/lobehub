'use client';

import { isAccountPoolRouted } from '@lobechat/heterogeneous-agents/quota';
import { Flexbox, Icon, Select, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { LayersIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { agentQuotaSelectors, useAgentQuotaStore } from '@/store/agentQuota';

const NONE = 'none';

/**
 * Bind a Claude Code agent to a subscription account pool. A bound agent no
 * longer runs on its own device and account choice: each run takes the pool
 * account with the most headroom, on a device signed in to it. The binding is
 * part of the agent's shared config, so only those who manage the agent change
 * it; everyone else sees which pool it runs on.
 */
const AccountPoolBinding = memo<{ agentId: string }>(({ agentId }) => {
  const { t } = useTranslation('chat');
  const useFetchQuotaPools = useAgentQuotaStore((s) => s.useFetchQuotaPools);
  useFetchQuotaPools();
  const pools = useAgentQuotaStore(agentQuotaSelectors.pools);
  const agencyConfig = useAgentStore(agentByIdSelectors.getAgencyConfigById(agentId));
  const poolId = agencyConfig?.accountPoolId;
  // Bound, but the agent's env picks its own login: runs skip the pool.
  const poolSkipped = !!poolId && !isAccountPoolRouted(agencyConfig);
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const { canManageAgent } = useAgentManagementAccess(agentId);
  const [saving, setSaving] = useState(false);

  const claudePools = (pools ?? []).filter((pool) => pool.provider === 'claude-code');
  const bound = poolId ? claudePools.find((pool) => pool.id === poolId) : undefined;
  // Nothing to choose from and nothing bound: stay out of the way.
  if (claudePools.length === 0 && !poolId) return null;

  const bind = async (value: string) => {
    setSaving(true);
    try {
      await updateAgentConfigById(agentId, {
        agencyConfig: { accountPoolId: value === NONE ? null : value },
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flexbox gap={6} style={{ marginBlockEnd: 8 }}>
      <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
        <Flexbox horizontal align={'center'} gap={6} style={{ flex: 'none' }}>
          <Icon color={cssVar.colorTextSecondary} icon={LayersIcon} size={14} />
          <Text style={{ fontSize: 13, whiteSpace: 'nowrap' }}>
            {t('heteroAgent.claudeQuota.manage.pool.label')}
          </Text>
        </Flexbox>
        <Select
          disabled={!canManageAgent}
          loading={saving}
          size={'small'}
          style={{ minWidth: 180 }}
          value={poolId ?? NONE}
          variant={'filled'}
          options={[
            { label: t('heteroAgent.claudeQuota.manage.pool.none'), value: NONE },
            ...claudePools.map((pool) => ({ label: pool.name, value: pool.id })),
            // A pool since deleted stays selectable as what the agent is bound to.
            ...(poolId && !bound
              ? [{ label: t('heteroAgent.claudeQuota.manage.pool.missing'), value: poolId }]
              : []),
          ]}
          onChange={(value) => void bind(value as string)}
        />
      </Flexbox>
      <Text style={{ fontSize: 12 }} type={'secondary'}>
        {poolSkipped
          ? t('heteroAgent.claudeQuota.manage.pool.envOverride')
          : poolId
            ? t('heteroAgent.claudeQuota.manage.pool.boundHint')
            : t('heteroAgent.claudeQuota.manage.pool.hint')}
      </Text>
    </Flexbox>
  );
});

AccountPoolBinding.displayName = 'AccountPoolBinding';

export default AccountPoolBinding;
