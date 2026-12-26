'use client';

import { Center, Empty, Flexbox, SearchBar, Tabs } from '@lobehub/ui';
import { CloudIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import AsyncError from '@/components/AsyncError';
import ListSkeleton from '@/components/ListSkeleton';
import DelayedFallback from '@/components/Skeleton/Delayed';

import SkillPageFrame from './SkillPageFrame';
import { SKILL_SYNC_GROUPS, skillSyncOverview, skillSyncStatus } from './skillSyncOverview';
import SyncHistory from './SyncHistory';
import SyncPendingList from './SyncPendingList';
import SyncStatusCard from './SyncStatusCard';
import { useSkillSync } from './useSkillSync';

/** This computer's skill folders against the library, all in one place (`/skills/sync`). */
const SkillSyncPage = () => {
  const { t } = useTranslation('setting');
  const { available, error, refresh, snapshot } = useSkillSync();
  const [keyword, setKeyword] = useState('');
  // In the address, so coming back from a skill lands on the same list.
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'history' ? 'history' : 'pending';

  if (!available)
    return (
      <Center flex={1} height={'100%'}>
        <Empty description={t('skillSync.page.unavailable')} icon={CloudIcon} />
      </Center>
    );
  if (!snapshot && error)
    return <AsyncError error={error} variant={'page'} onRetry={() => void refresh()} />;

  const overview = skillSyncOverview(snapshot);
  const status = skillSyncStatus(snapshot, overview, !!error || !!snapshot?.lastError);
  const pending = SKILL_SYNC_GROUPS.reduce((sum, key) => sum + overview.groups[key].length, 0);

  return (
    <SkillPageFrame title={t('skillSync.page.title')}>
      <Flexbox flex={1} style={{ minHeight: 0, overflowY: 'auto' }}>
        <Flexbox
          gap={24}
          paddingBlock={24}
          paddingInline={24}
          style={{ marginInline: 'auto', maxWidth: 848 }}
          width={'100%'}
        >
          <SyncStatusCard overview={overview} status={status} />
          <Flexbox horizontal align={'center'} gap={12} justify={'space-between'} wrap={'wrap'}>
            <Tabs
              activeKey={tab}
              style={{ width: 'auto' }}
              items={[
                {
                  key: 'pending',
                  label: `${t('skillSync.pending.title')}${pending > 0 ? ` ${pending}` : ''}`,
                },
                { key: 'history', label: t('skillSync.history.title') },
              ]}
              onChange={(key) =>
                setParams(key === 'history' ? { tab: 'history' } : {}, { replace: true })
              }
            />
            {tab === 'pending' && pending > 0 && (
              <SearchBar
                allowClear
                placeholder={t('skillSync.pending.search')}
                style={{ width: 200 }}
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
            )}
          </Flexbox>
          {!snapshot ? (
            <DelayedFallback>
              <ListSkeleton />
            </DelayedFallback>
          ) : tab === 'history' ? (
            <SyncHistory history={snapshot.history} />
          ) : (
            <SyncPendingList keyword={keyword.trim()} overview={overview} />
          )}
        </Flexbox>
      </Flexbox>
    </SkillPageFrame>
  );
};

SkillSyncPage.displayName = 'SkillSyncPage';

export default SkillSyncPage;
