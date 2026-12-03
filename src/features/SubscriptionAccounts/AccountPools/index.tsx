'use client';

import { Button, Empty, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { PlusIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import SkeletonBar from '@/components/Skeleton/Bar';
import { usePermission } from '@/hooks/usePermission';
import { cacheScope } from '@/libs/replica';
import { useClientDataSWR } from '@/libs/swr';
import { agentQuotaService } from '@/services/agentQuota';
import { agentQuotaSelectors, type QuotaAccount, useAgentQuotaStore } from '@/store/agentQuota';

import PoolCard from './PoolCard';
import { openPoolFormModal } from './PoolFormModal';

/** Re-render every minute, so reset times stay worded right. */
const useNow = () => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
};

/**
 * Whether drag-and-drop priority is open to the current scope (personal or
 * workspace), as the server's feature flags decide. Off until it answers.
 */
const usePoolReorderable = () => {
  const scope = cacheScope.use();
  const { data } = useClientDataSWR(['agentQuota.poolFeatures', scope], () =>
    agentQuotaService.getPoolFeatures(),
  );
  return data?.reorder === true;
};

/**
 * Whether the caller may change pools: workspace admins and owners, or the
 * owner of a personal scope. The server enforces the same rule.
 */
export const useCanManagePools = () => {
  const activeWorkspaceId = useActiveWorkspaceId();
  const { allowed } = usePermission('manage_settings');
  return !activeWorkspaceId || allowed;
};

/**
 * The scope's subscription account pools. An agent bound to a pool runs on
 * whichever pool account has the most headroom, on a device signed in to it,
 * so this view shows each account in that order with its devices and resets.
 */
const AccountPools = ({ accounts }: { accounts: QuotaAccount[] }) => {
  const { t } = useTranslation('setting');
  const useFetchQuotaPools = useAgentQuotaStore((s) => s.useFetchQuotaPools);
  const { error, revalidate } = useFetchQuotaPools();
  const scope = cacheScope.use();
  const confirmed = useAgentQuotaStore(agentQuotaSelectors.isPoolsConfirmed(scope));
  const pools = useAgentQuotaStore(agentQuotaSelectors.pools);
  const canManage = useCanManagePools();
  const now = useNow();
  const reorderable = usePoolReorderable();

  if (!pools?.length && !confirmed && !error)
    return (
      <Flexbox gap={8}>
        {Array.from({ length: 2 }, (_, i) => (
          <SkeletonBar height={120} key={i} radius={cssVar.borderRadiusLG} />
        ))}
      </Flexbox>
    );

  if (!pools?.length && error)
    return (
      <Flexbox align={'center'} gap={12} paddingBlock={40}>
        <Empty description={t('subscriptionAccounts.pools.loadFailed')} />
        <Button onClick={() => void revalidate()}>{t('retry', { ns: 'common' })}</Button>
      </Flexbox>
    );

  const create = canManage && (
    <Button
      icon={PlusIcon}
      variant={pools?.length ? 'outline' : 'primary'}
      onClick={() => openPoolFormModal()}
    >
      {t('subscriptionAccounts.pools.create')}
    </Button>
  );

  if (!pools?.length)
    return (
      <Flexbox align={'center'} gap={12} paddingBlock={40}>
        <Empty
          title={t('subscriptionAccounts.pools.empty.title')}
          description={
            canManage
              ? t('subscriptionAccounts.pools.empty.descAdmin')
              : t('subscriptionAccounts.pools.empty.descMember')
          }
        />
        {create}
      </Flexbox>
    );

  return (
    <Flexbox gap={12}>
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
        <Text fontSize={13} type={'secondary'}>
          {t('subscriptionAccounts.pools.desc')}
        </Text>
        {create}
      </Flexbox>
      {pools.map((pool) => (
        <PoolCard
          accounts={accounts}
          canManage={canManage}
          key={pool.id}
          now={now}
          pool={pool}
          reorderable={reorderable}
        />
      ))}
    </Flexbox>
  );
};

export default AccountPools;
