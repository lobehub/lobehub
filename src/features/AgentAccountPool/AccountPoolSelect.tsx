'use client';

import { Select } from '@lobehub/ui';
import { type CSSProperties, memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentAccountPool } from './useAgentAccountPool';

const NONE = 'none';

interface AccountPoolSelectProps {
  agentId: string;
  style?: CSSProperties;
}

/** Pick the account pool an agent runs on, among the pools of its own type. */
const AccountPoolSelect = memo<AccountPoolSelectProps>(({ agentId, style }) => {
  const { t } = useTranslation('chat');
  const { bind, bound, canManage, poolId, pools, saving } = useAgentAccountPool(agentId);
  // A pool of another type stays listed while the agent is still bound to it,
  // named for what it is; a deleted one is named as deleted.
  const stale = poolId && !pools.some((pool) => pool.id === poolId);

  return (
    <Select
      disabled={!canManage}
      loading={saving}
      style={{ minWidth: 0, ...style }}
      value={poolId ?? NONE}
      variant={'filled'}
      options={[
        { label: t('heteroAgent.claudeQuota.manage.pool.none'), value: NONE },
        ...pools.map((pool) => ({ label: pool.name, value: pool.id })),
        ...(stale
          ? [
              {
                label: bound
                  ? t('heteroAgent.claudeQuota.manage.pool.otherType', { name: bound.name })
                  : t('heteroAgent.claudeQuota.manage.pool.missing'),
                value: poolId,
              },
            ]
          : []),
      ]}
      onChange={(value) => void bind(value === NONE ? null : (value as string))}
    />
  );
});

AccountPoolSelect.displayName = 'AccountPoolSelect';

export default AccountPoolSelect;
