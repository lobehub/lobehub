'use client';

import { Flexbox, Segmented, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AccountPoolSelect from './AccountPoolSelect';
import { useAgentAccountPool } from './useAgentAccountPool';

interface SubscriptionModeSwitchProps {
  agentId: string;
  /** Drop the field label: the host already titles the control. */
  hideLabel?: boolean;
}

/**
 * How the agent picks the subscription its runs spend: the bound device's
 * login, or an account the pool assigns. Each option says what it does, the
 * pool option is greyed with its reason when it cannot apply, and choosing the
 * pool then picks which one. Switching back to the device keeps the pool.
 */
const SubscriptionModeSwitch = memo<SubscriptionModeSwitchProps>(({ agentId, hideLabel }) => {
  const { t } = useTranslation('chat');
  const {
    bind,
    canManage,
    envPicksLogin,
    isPersonalPick,
    mode,
    poolId,
    pools,
    provider,
    saving,
    setMode,
  } = useAgentAccountPool(agentId);
  // A type no pool can schedule has nothing to choose.
  if (!provider) return null;

  const noPool = pools.length === 0 && !poolId;
  const poolLockReason = envPicksLogin
    ? t('heteroAgent.subscriptionMode.poolEnvLocked')
    : noPool
      ? t('heteroAgent.subscriptionMode.poolUnavailable')
      : undefined;

  const handleChange = (next: string | number) => {
    if (next === 'pool') {
      // First time in pool mode: bind the first pool so the switch alone is enough.
      // Pool mode without a pool would quietly run on the device login, so never save it bare.
      if (!poolId) return void bind(pools[0].id);
      return void setMode('pool');
    }
    return void setMode('device');
  };

  return (
    <Flexbox gap={8}>
      <Flexbox horizontal align={'center'} gap={12}>
        {!hideLabel && (
          <span style={{ flexShrink: 0, fontSize: 13, whiteSpace: 'nowrap' }}>
            {t('heteroAgent.subscriptionMode.label')}
          </span>
        )}
        <Segmented
          block
          disabled={!canManage || saving}
          style={{ flex: 1, maxWidth: 360 }}
          value={mode}
          options={[
            { label: t('heteroAgent.subscriptionMode.device'), value: 'device' },
            {
              disabled: !!poolLockReason && mode !== 'pool',
              label: t('heteroAgent.subscriptionMode.pool'),
              value: 'pool',
            },
          ]}
          onChange={handleChange}
        />
      </Flexbox>
      <Text fontSize={12} type={'secondary'}>
        {mode === 'pool'
          ? t('heteroAgent.subscriptionMode.poolDesc')
          : t('heteroAgent.subscriptionMode.deviceDesc')}
      </Text>
      {isPersonalPick && (
        <Text fontSize={12} type={'secondary'}>
          {t('heteroAgent.subscriptionMode.memberHint')}
        </Text>
      )}
      {poolLockReason && (
        <Text fontSize={12} type={'warning'}>
          {poolLockReason}
        </Text>
      )}
      {mode === 'pool' && (
        <AccountPoolSelect agentId={agentId} style={{ maxWidth: 360, width: '100%' }} />
      )}
    </Flexbox>
  );
});

SubscriptionModeSwitch.displayName = 'SubscriptionModeSwitch';

export default SubscriptionModeSwitch;
