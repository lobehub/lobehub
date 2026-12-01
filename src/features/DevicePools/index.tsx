'use client';

import { Button, Empty, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { PlusIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SkeletonBar from '@/components/Skeleton/Bar';
import { useCanManagePools } from '@/features/SubscriptionAccounts/AccountPools';
import { devicePoolSelectors, useDevicePoolStore } from '@/store/devicePool';

import PoolCard from './PoolCard';
import { openDevicePoolFormModal } from './PoolFormModal';

/**
 * The scope's device pools. An agent bound to a pool runs on whichever pool
 * device is online and least busy, so each pool shows its devices in the order
 * the scheduler tries them.
 */
const DevicePools = () => {
  const { t } = useTranslation('setting');
  const useFetchDevicePools = useDevicePoolStore((s) => s.useFetchDevicePools);
  const { error, revalidate } = useFetchDevicePools();
  const pools = useDevicePoolStore(devicePoolSelectors.pools);
  const canManage = useCanManagePools();

  // Nothing painted yet: the persisted list or the first read is still on its way.
  if (!pools && !error)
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
        <Empty description={t('devicePools.loadFailed')} />
        <Button onClick={() => void revalidate()}>{t('retry', { ns: 'common' })}</Button>
      </Flexbox>
    );

  const create = canManage && (
    <Button
      icon={PlusIcon}
      type={pools?.length ? 'default' : 'primary'}
      onClick={() => openDevicePoolFormModal()}
    >
      {t('devicePools.create')}
    </Button>
  );

  if (!pools?.length)
    return (
      <Flexbox align={'center'} gap={12} paddingBlock={40}>
        <Empty
          title={t('devicePools.empty.title')}
          description={
            canManage ? t('devicePools.empty.descAdmin') : t('devicePools.empty.descMember')
          }
        />
        {create}
      </Flexbox>
    );

  return (
    <Flexbox gap={12}>
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
        <Text fontSize={13} type={'secondary'}>
          {t('devicePools.desc')}
        </Text>
        {create}
      </Flexbox>
      {pools.map((pool) => (
        <PoolCard canManage={canManage} key={pool.id} pool={pool} />
      ))}
    </Flexbox>
  );
};

export default DevicePools;
