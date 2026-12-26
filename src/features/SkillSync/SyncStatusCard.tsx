'use client';

import { Block, Button, cssVar, Flexbox, Icon, Switch, Text, toast } from '@lobehub/ui';
import { cssVar as sxVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import {
  CircleCheckIcon,
  CloudIcon,
  CloudUploadIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useElectronStore } from '@/store/electron';

import type { SkillSyncOverview, SkillSyncStatus } from './skillSyncOverview';
import { useSkillSync, useSkillSyncRun } from './useSkillSync';

const STATUS_ICON: Record<SkillSyncStatus, { color: string; icon: typeof CloudIcon }> = {
  changes: { color: cssVar.colorInfo, icon: CloudUploadIcon },
  checking: { color: cssVar.colorTextTertiary, icon: CloudIcon },
  decide: { color: cssVar.colorWarning, icon: TriangleAlertIcon },
  failed: { color: cssVar.colorWarning, icon: TriangleAlertIcon },
  idle: { color: cssVar.colorTextTertiary, icon: CloudIcon },
  synced: { color: cssVar.colorSuccess, icon: CircleCheckIcon },
  syncing: { color: cssVar.colorInfo, icon: RefreshCwIcon },
};

const styles = stylex.create({
  auto: {
    borderBlockStartColor: sxVar.colorFillSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
  },
  row: {
    paddingBlock: 16,
    paddingInline: 16,
  },
});

interface SyncStatusCardProps {
  overview: SkillSyncOverview;
  status: SkillSyncStatus;
}

/** How this computer stands against the cloud, one run on demand, and the switch. */
const SyncStatusCard = ({ overview, status }: SyncStatusCardProps) => {
  const { t } = useTranslation(['setting', 'common']);
  const { error, snapshot } = useSkillSync();
  const run = useSkillSyncRun();
  const setSkillAutoSync = useElectronStore((s) => s.setSkillAutoSync);
  const { changes, decide } = overview.groups;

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

  const shown = run.running ? 'syncing' : status;
  const title = () => {
    if (shown === 'decide') return t('skillSync.status.decide', { count: decide.length });
    if (shown === 'changes') return t('skillSync.status.changes', { count: changes.length });
    return t(`skillSync.status.${shown}`);
  };

  // A single upload or download counts too, although only a full run sets `lastSyncedAt`.
  const lastSyncedAt = Math.max(snapshot?.lastSyncedAt ?? 0, snapshot?.history[0]?.at ?? 0);
  const lastSynced =
    lastSyncedAt > 0 && t('skillSync.status.lastSynced', { time: dayjs(lastSyncedAt).fromNow() });
  const description = () => {
    if (shown === 'failed')
      return (error instanceof Error ? error.message : undefined) ?? snapshot?.lastError;
    if (shown === 'idle') return t('skillSync.status.idleDesc');
    return [
      lastSynced,
      overview.synced > 0 && t('skillSync.status.count', { count: overview.synced }),
    ]
      .filter(Boolean)
      .join(' · ');
  };
  const detail = description();
  const { color, icon } = STATUS_ICON[shown];
  // Before anything is followed, a run would find nothing to do.
  const followed =
    shown === 'failed' || !!snapshot?.autoSync || overview.synced + changes.length > 0;

  return (
    <Block variant={'outlined'}>
      <Flexbox
        horizontal
        align={'center'}
        gap={12}
        role={'status'}
        wrap={'wrap'}
        {...stylex.props(styles.row)}
      >
        <Icon color={color} icon={icon} size={ICON_SIZE.xxl} style={{ flex: 'none' }} />
        <Flexbox flex={1} gap={2} style={{ minWidth: 200 }}>
          <Text fontSize={16} weight={600}>
            {title()}
          </Text>
          {detail && (
            <Text fontSize={13} type={'secondary'}>
              {detail}
            </Text>
          )}
        </Flexbox>
        {followed && (
          <Button icon={RefreshCwIcon} loading={run.running} onClick={() => run.syncNow()}>
            {t(shown === 'failed' ? 'common:retry' : 'skillSync.action.syncNow')}
          </Button>
        )}
      </Flexbox>
      <Flexbox horizontal align={'center'} gap={16} {...stylex.props(styles.row, styles.auto)}>
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Text weight={500}>{t('skillSync.auto.title')}</Text>
          <Text fontSize={13} type={'secondary'}>
            {t('skillSync.auto.desc')}
          </Text>
        </Flexbox>
        <Switch
          aria-label={t('skillSync.auto.title')}
          checked={!!snapshot?.autoSync}
          disabled={!snapshot}
          onChange={(checked) => void toggle(checked)}
        />
      </Flexbox>
    </Block>
  );
};

SyncStatusCard.displayName = 'SkillSyncStatusCard';

export default SyncStatusCard;
