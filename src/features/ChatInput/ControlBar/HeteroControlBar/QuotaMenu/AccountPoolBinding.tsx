'use client';

import { Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { LayersIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AccountPoolSelect from '@/features/AgentAccountPool/AccountPoolSelect';
import { useAccountPoolFeatures } from '@/features/AgentAccountPool/useAccountPoolFeatures';
import { useAgentAccountPool } from '@/features/AgentAccountPool/useAgentAccountPool';

/**
 * Bind an agent to a subscription account pool of its type. A bound agent no
 * longer runs on its own device and account choice: each run takes the pool
 * account with the most headroom, on a device signed in to it.
 */
const AccountPoolBinding = memo<{ agentId: string }>(({ agentId }) => {
  const { t } = useTranslation('chat');
  const { poolId, poolSkipped, pools, provider } = useAgentAccountPool(agentId);
  const { enabled } = useAccountPoolFeatures();
  // Pools are gated, and with nothing to choose from or bound: stay out of the way.
  if (!enabled || !provider || (pools.length === 0 && !poolId)) return null;

  return (
    <Flexbox gap={6} style={{ marginBlockEnd: 8 }}>
      {/* The label keeps its width: a narrow modal squeezes the select, not the label. */}
      <Flexbox horizontal align={'center'} gap={12}>
        <Flexbox horizontal align={'center'} gap={6} style={{ flexShrink: 0, fontSize: 13 }}>
          <Icon color={cssVar.colorTextSecondary} icon={LayersIcon} />
          <span style={{ fontSize: 13, whiteSpace: 'nowrap', wordBreak: 'keep-all' }}>
            {t('heteroAgent.claudeQuota.manage.pool.label')}
          </span>
        </Flexbox>
        <AccountPoolSelect agentId={agentId} style={{ flex: 1 }} />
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
