'use client';

import { Button, Center, Empty, Flexbox, Switch, Text, toast } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { CloudIcon, RefreshCwIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import ListSkeleton from '@/components/ListSkeleton';
import DelayedFallback from '@/components/Skeleton/Delayed';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useElectronStore } from '@/store/electron';

import { skillSyncOverview, skillSyncStatus } from '../SkillSync/skillSyncOverview';
import { useSkillSync, useSkillSyncRun } from '../SkillSync/useSkillSync';
import PageFrame from './PageFrame';
import { FILTER_PARAM, SKILLS_PATH } from './paths';
import SyncHistory from './SyncHistory';

const styles = stylex.create({
  column: {
    display: 'flex',
    flexDirection: 'column',
    gap: 28,
    marginInline: 'auto',
    maxWidth: 780,
    paddingBlock: 16,
  },
});

const Row = ({
  children,
  desc,
  title,
}: {
  children?: ReactNode;
  desc?: ReactNode;
  title: string;
}) => (
  <Flexbox horizontal align={'center'} gap={12} wrap={'wrap'}>
    <Flexbox flex={1} gap={2} style={{ minWidth: 200 }}>
      <Text weight={600}>{title}</Text>
      {desc && (
        <Text fontSize={13} type={'secondary'}>
          {desc}
        </Text>
      )}
    </Flexbox>
    {children}
  </Flexbox>
);

/** How this computer stands against the cloud, and what went between them (`/skills/sync`). */
const SyncPage = () => {
  const { t } = useTranslation(['setting', 'common']);
  const { available, error, refresh, snapshot } = useSkillSync();
  const run = useSkillSyncRun();
  const setSkillAutoSync = useElectronStore((s) => s.setSkillAutoSync);

  if (!available)
    return (
      <Center flex={1} height={'100%'}>
        <Empty description={t('skillSync.page.unavailable')} icon={CloudIcon} />
      </Center>
    );
  if (!snapshot && error)
    return <AsyncError error={error} variant={'page'} onRetry={() => void refresh()} />;

  const overview = skillSyncOverview(snapshot);
  const { changes, decide } = overview.groups;
  const status = run.running
    ? 'syncing'
    : skillSyncStatus(snapshot, overview, !!error || !!snapshot?.lastError);

  const toggle = async (enabled: boolean) => {
    try {
      await setSkillAutoSync(enabled);
    } catch (cause) {
      toast.error({
        description: cause instanceof Error ? cause.message : undefined,
        title: t('skillSync.toast.failed'),
      });
    }
  };

  const title = () => {
    if (status === 'decide') return t('skillSync.status.decide', { count: decide.length });
    if (status === 'changes') return t('skillSync.status.changes', { count: changes.length });
    return t(`skillSync.status.${status}`);
  };
  // A single upload or download counts too, although only a full run sets `lastSyncedAt`.
  const lastSyncedAt = Math.max(snapshot?.lastSyncedAt ?? 0, snapshot?.history[0]?.at ?? 0);
  const desc = () => {
    if (status === 'failed')
      return (error instanceof Error ? error.message : undefined) ?? snapshot?.lastError;
    if (status === 'idle') return t('skillSync.status.idleDesc');
    return [
      overview.synced > 0 && t('skillSync.status.count', { count: overview.synced }),
      lastSyncedAt > 0 && t('skillSync.status.lastSynced', { time: dayjs(lastSyncedAt).fromNow() }),
    ]
      .filter(Boolean)
      .join(' · ');
  };
  // Before anything is followed, a run would find nothing to do.
  const followed =
    status === 'failed' || !!snapshot?.autoSync || overview.synced + changes.length > 0;

  return (
    <PageFrame
      back={{ label: t('skillCenter.nav.library'), to: SKILLS_PATH }}
      title={t('skillSync.page.title')}
    >
      <div {...stylex.props(styles.column)}>
        <Row desc={desc()} title={title()}>
          <Flexbox horizontal gap={8}>
            {decide.length > 0 && (
              <WorkspaceLink to={`${SKILLS_PATH}?${FILTER_PARAM}=decide`}>
                <Button tabIndex={-1} variant={'secondary'}>
                  {t('skillCenter.sync.review')}
                </Button>
              </WorkspaceLink>
            )}
            {followed && (
              <Button
                icon={RefreshCwIcon}
                loading={run.running}
                variant={'secondary'}
                onClick={() => run.syncNow()}
              >
                {t(status === 'failed' ? 'common:retry' : 'skillSync.action.syncNow')}
              </Button>
            )}
          </Flexbox>
        </Row>
        <Row desc={t('skillSync.auto.desc')} title={t('skillSync.auto.title')}>
          <Switch
            aria-label={t('skillSync.auto.title')}
            checked={!!snapshot?.autoSync}
            disabled={!snapshot}
            onChange={(checked) => void toggle(checked)}
          />
        </Row>
        <Flexbox gap={12}>
          <Text as={'h2'} fontSize={14} style={{ margin: 0 }} weight={600}>
            {t('skillSync.history.title')}
          </Text>
          {snapshot ? (
            <SyncHistory history={snapshot.history} />
          ) : (
            <DelayedFallback>
              <ListSkeleton />
            </DelayedFallback>
          )}
        </Flexbox>
      </div>
    </PageFrame>
  );
};

SyncPage.displayName = 'SkillSyncPage';

export default SyncPage;
