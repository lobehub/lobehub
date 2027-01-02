'use client';

import type { SandboxDrive } from '@lobechat/builtin-tool-cloud-sandbox';
import { Button, Center, Flexbox, Icon, Tabs, Text } from '@lobehub/ui';
import { ChartPieIcon, LockIcon, UsersIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { SandboxStorageUpgradeGuide } from '@/business/client/features/SandboxStorageUpsell';
import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import RowsSketch from '@/components/Skeleton/Sketch/Rows';
import { MAX_WIDTH } from '@/const/layoutTokens';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useSandboxDriveEntitlement } from '@/hooks/useSandboxDriveEntitlement';

import StorageCleanup from './Cleanup';
import DriveExplorer from './DriveExplorer';
import DriveUsage from './DriveUsage';
import OverQuotaBanner from './OverQuotaBanner';
import { useDriveTab, useDriveView } from './useDriveTab';

/**
 * The cloud sandbox's drives: what is on them, how much they hold, and — for
 * an account without one — the way to a plan that has one. The one place
 * storage is set out; the environments page keeps to definitions.
 *
 * A workspace has two drives, behind tabs: the public drive every member
 * browses and works in, and the member's own personal drive, which nobody
 * else can reach. A personal account has its personal drive alone. The open
 * drive lives in `?drive=public|personal`, so it survives a reload and links.
 */
const DriveSettings = memo(() => {
  const { t } = useTranslation(['setting', 'common', 'file']);
  const workspaceId = useActiveWorkspaceId();
  const workspaceSlug = useActiveWorkspaceSlug();
  const isWorkspace = !!workspaceId;
  const { entitled, error, migration, retry } = useSandboxDriveEntitlement();
  const drives: SandboxDrive[] =
    migration?.drives ?? (isWorkspace ? ['public', 'personal'] : ['personal']);
  const [active, setActive] = useDriveTab(drives);
  const [view, setView] = useDriveView();

  // Whether the plan has a drive could not be read: say so and offer it
  // again, rather than a spinner that never resolves.
  if (entitled === undefined && error) {
    return (
      <Center gap={12} style={{ minHeight: 320 }}>
        <Text type={'secondary'}>{t('drive.loadFailed')}</Text>
        <Button onClick={retry}>{t('retry', { ns: 'common' })}</Button>
      </Center>
    );
  }

  if (entitled === undefined) {
    return (
      <RowsSketch
        lead={'square'}
        rows={6}
        style={{ maxWidth: MAX_WIDTH, paddingInline: 12, width: '100%' }}
      />
    );
  }

  if (migration && drives.length === 0) {
    return <Text type={'secondary'}>{t('drive.migration.unavailable', { ns: 'file' })}</Text>;
  }
  if (!entitled && !migration) {
    return (
      <Flexbox style={{ maxWidth: MAX_WIDTH, width: '100%' }}>
        <SandboxStorageUpgradeGuide />
      </Flexbox>
    );
  }

  return (
    <Flexbox gap={12} style={{ maxWidth: MAX_WIDTH, width: '100%' }}>
      {migration && (
        <Text>
          {migration.readOnly
            ? t('drive.migration.export', { ns: 'file' })
            : t('drive.migration.grace', {
                ns: 'file',
                date: new Date(migration.readOnlyAt).toLocaleString(),
              })}
        </Text>
      )}
      {migration && (
        <Link to={buildWorkspaceAwarePath('/settings/devices', workspaceSlug)}>
          {t('drive.migration.openDevices', { ns: 'file' })}
        </Link>
      )}
      {/* A workspace's drives share one pool, so its meter sits beside the
          tabs that switch between them, not inside either drive. */}
      {isWorkspace && (
        <Flexbox horizontal align={'center'} gap={12} justify={'space-between'} wrap={'wrap'}>
          <Flexbox flex={'none'}>
            <Tabs
              activeKey={active}
              items={drives.map((key) => ({
                icon: <Icon icon={key === 'public' ? UsersIcon : LockIcon} />,
                key,
                label: t(`drive.tabs.${key}`),
              }))}
              onChange={(key) => setActive(key as SandboxDrive)}
            />
          </Flexbox>
          {!migration && <DriveUsage />}
        </Flexbox>
      )}
      {!migration && view === 'files' && <OverQuotaBanner onCleanup={() => setView('cleanup')} />}
      {/* Keyed on the drive, so a path browsed on one never carries to the other. */}
      {!migration && view === 'cleanup' ? (
        <StorageCleanup
          drive={active}
          key={`${workspaceId ?? 'personal'}:${active}`}
          onBack={() => setView('files')}
        />
      ) : (
        <DriveExplorer
          drive={active}
          isWorkspace={isWorkspace}
          key={`${workspaceId ?? 'personal'}:${active}`}
          readOnly={migration?.readOnly}
          toolbarExtra={
            !migration && (
              <>
                {!isWorkspace && <DriveUsage />}
                <Button
                  icon={<Icon icon={ChartPieIcon} />}
                  size={'small'}
                  onClick={() => setView('cleanup')}
                >
                  {t('drive.cleanup.entry')}
                </Button>
              </>
            )
          }
        />
      )}
    </Flexbox>
  );
});

DriveSettings.displayName = 'DriveSettings';

export default DriveSettings;
