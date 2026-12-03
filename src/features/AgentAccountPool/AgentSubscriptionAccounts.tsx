'use client';

import type { AccountPoolProvider } from '@lobechat/types';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { ExternalLinkIcon } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  PoolDeviceLabel,
  PoolStateTag,
} from '@/features/SubscriptionAccounts/AccountPools/PoolMemberRow';
import {
  accountDisplayName,
  providerAvatar,
  WindowMeter,
} from '@/features/SubscriptionAccounts/AccountRow';
import {
  deriveAccountView,
  isSubscriptionProvider,
} from '@/features/SubscriptionAccounts/accountView';
import { POOLS_TAB_PATH } from '@/features/SubscriptionAccounts/usePageTab';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { agentQuotaSelectors, type QuotaAccount, useAgentQuotaStore } from '@/store/agentQuota';

import AccountPoolSelect from './AccountPoolSelect';
import { useAgentAccountPool } from './useAgentAccountPool';

/** The scheduling view moves with every run and device connection. */
const STATUS_REFRESH_MS = 30_000;

const METER_WIDTH = 200;

const Row = ({
  avatar,
  meters,
  name,
  side,
  state,
}: {
  avatar: ReactNode;
  meters: ReactNode;
  name: string;
  side?: ReactNode;
  state?: ReactNode;
}) => (
  <Flexbox
    horizontal
    align={'center'}
    gap={12}
    paddingInline={12}
    style={{ borderRadius: cssVar.borderRadius, paddingBlock: 8 }}
    wrap={'wrap'}
  >
    <Flexbox horizontal align={'center'} gap={8} style={{ flex: 1, minWidth: 160 }}>
      {avatar}
      <Flexbox gap={2} style={{ minWidth: 0 }}>
        <Text ellipsis weight={500}>
          {name}
        </Text>
        {side}
      </Flexbox>
    </Flexbox>
    {state && <Flexbox style={{ flex: 'none', minWidth: 72 }}>{state}</Flexbox>}
    <Flexbox gap={2} style={{ flex: 'none', width: METER_WIDTH }}>
      {meters}
    </Flexbox>
  </Flexbox>
);

/** The bound pool's accounts, in the order the next run tries them. */
const PoolAccounts = ({ poolId, provider }: { poolId: string; provider: AccountPoolProvider }) => {
  const { t } = useTranslation('setting');
  const useFetchQuotaPoolStatus = useAgentQuotaStore((s) => s.useFetchQuotaPoolStatus);
  useFetchQuotaPoolStatus(poolId, { refreshInterval: STATUS_REFRESH_MS });
  const status = useAgentQuotaStore(agentQuotaSelectors.poolStatus(poolId));

  if (!status) return null;
  if (status.accounts.length === 0)
    return (
      <Text fontSize={12} type={'secondary'}>
        {t('subscriptionAccounts.pools.emptyMembers.member')}
      </Text>
    );

  return (
    <Flexbox gap={2}>
      {status.accounts.map((account) => (
        <Row
          avatar={providerAvatar(provider, 24)}
          key={account.accountId}
          name={account.name ?? account.accountId}
          state={<PoolStateTag status={account} />}
          meters={
            <>
              <WindowMeter
                label={t('subscriptionAccounts.meter.session')}
                value={account.sessionUtil}
              />
              <WindowMeter
                label={t('subscriptionAccounts.meter.weekly')}
                value={account.weeklyUtil}
              />
            </>
          }
          side={
            account.devices.length > 0 ? (
              <Flexbox horizontal gap={12} wrap={'wrap'}>
                {account.devices.map((device) => (
                  <PoolDeviceLabel
                    key={device.deviceId}
                    name={device.name}
                    online={device.online}
                  />
                ))}
              </Flexbox>
            ) : (
              <Text fontSize={12} type={'secondary'}>
                {t('subscriptionAccounts.pools.noDevice')}
              </Text>
            )
          }
        />
      ))}
    </Flexbox>
  );
};

const ScopeAccountRow = ({ account }: { account: QuotaAccount }) => {
  const { t } = useTranslation('setting');
  const useFetchQuotaReadings = useAgentQuotaStore((s) => s.useFetchQuotaReadings);
  useFetchQuotaReadings(account.id);
  const readings = useAgentQuotaStore(agentQuotaSelectors.readings(account.id));
  // Read once per mount: the meters only change when new readings arrive.
  const [now] = useState(Date.now);
  const view = deriveAccountView(account, readings, now);
  return (
    <Row
      avatar={isSubscriptionProvider(account.provider) && providerAvatar(account.provider, 24)}
      name={accountDisplayName(account)}
      meters={
        <>
          <WindowMeter
            label={t('subscriptionAccounts.meter.session')}
            value={view.session?.usedPercent}
          />
          <WindowMeter
            label={t('subscriptionAccounts.meter.weekly')}
            value={view.weekly?.usedPercent}
          />
        </>
      }
    />
  );
};

/** The subscription accounts of the agent's type in this scope, before any pool is bound. */
const ScopeAccounts = ({ provider }: { provider: AccountPoolProvider }) => {
  const { t } = useTranslation('setting');
  const useFetchQuotaAccounts = useAgentQuotaStore((s) => s.useFetchQuotaAccounts);
  useFetchQuotaAccounts();
  const accounts = useAgentQuotaStore(agentQuotaSelectors.accounts)?.filter(
    (account) => account.provider === provider,
  );
  if (!accounts) return null;
  if (accounts.length === 0)
    return (
      <Text fontSize={12} type={'secondary'}>
        {t('settingAgent.subscriptionAccounts.noAccounts')}
      </Text>
    );
  return (
    <Flexbox gap={2}>
      {accounts.map((account) => (
        <ScopeAccountRow account={account} key={account.id} />
      ))}
    </Flexbox>
  );
};

/** Opens the Pools tab of the scope's Subscription Accounts page. */
export const ManagePoolsButton = memo(() => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  return (
    <Button
      icon={ExternalLinkIcon}
      size={'small'}
      variant={'ghost'}
      onClick={() => navigate(POOLS_TAB_PATH)}
    >
      {t('settingAgent.subscriptionAccounts.managePools')}
    </Button>
  );
});

ManagePoolsButton.displayName = 'ManagePoolsButton';

/**
 * The agent's subscription accounts on its settings page: the pool it runs on,
 * chosen among pools of its own type, and the accounts behind it — the pool's
 * accounts in scheduling order once bound, the scope's accounts of its type
 * before that.
 */
const AgentSubscriptionAccounts = memo<{ agentId: string }>(({ agentId }) => {
  const { t } = useTranslation(['setting', 'chat']);
  const { bound, poolId, poolSkipped, provider } = useAgentAccountPool(agentId);
  if (!provider) return null;

  const hint = poolSkipped
    ? t('heteroAgent.claudeQuota.manage.pool.envOverride', { ns: 'chat' })
    : poolId
      ? t('heteroAgent.claudeQuota.manage.pool.boundHint', { ns: 'chat' })
      : t('settingAgent.subscriptionAccounts.unboundHint');

  return (
    <Flexbox gap={12}>
      <Flexbox horizontal align={'center'} gap={12}>
        <span style={{ flexShrink: 0, fontSize: 13, whiteSpace: 'nowrap' }}>
          {t('heteroAgent.claudeQuota.manage.pool.label', { ns: 'chat' })}
        </span>
        <AccountPoolSelect agentId={agentId} style={{ maxWidth: 320, width: '100%' }} />
      </Flexbox>
      <Text fontSize={12} type={'secondary'}>
        {hint}
      </Text>
      <Text fontSize={12} type={'secondary'} weight={500}>
        {bound
          ? t('settingAgent.subscriptionAccounts.poolAccounts', { name: bound.name })
          : t('settingAgent.subscriptionAccounts.scopeAccounts')}
      </Text>
      {bound && poolId ? (
        <PoolAccounts poolId={poolId} provider={provider} />
      ) : (
        <ScopeAccounts provider={provider} />
      )}
    </Flexbox>
  );
});

AgentSubscriptionAccounts.displayName = 'AgentSubscriptionAccounts';

export default AgentSubscriptionAccounts;
