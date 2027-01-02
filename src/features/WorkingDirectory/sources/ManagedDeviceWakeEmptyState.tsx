import { ICON_DISPLAY_SIZE } from '@lobechat/const/iconSize';
import { Button, Empty, Icon, Spin } from '@lobehub/ui';
import { CloudIcon, CloudOffIcon, MonitorOffIcon, RefreshCwIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext } from 'react-router';

import { MANAGED_DEVICE_USAGE_PATH } from '@/features/ChatInput/ControlBar/showManagedDeviceWakeError';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import type { ManagedDeviceWakeStateKind } from './managedDeviceWakeState';

/** Sends the owner to buy device time / raise the running-machine limit after a refused wake. */
export const CloudWakeUpgradeAction = memo<{
  size?: 'small';
  variant?: 'outline' | 'primary';
}>(({ size, variant = 'primary' }) => {
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();

  return (
    <Button size={size} variant={variant} onClick={() => navigate(MANAGED_DEVICE_USAGE_PATH)}>
      {t('heteroAgent.executionTarget.wakeUpgradeAction')}
    </Button>
  );
});

CloudWakeUpgradeAction.displayName = 'CloudWakeUpgradeAction';

/**
 * Each surface words the sleeping / waking states for what it shows: the Files
 * tree speaks of workspace files, the preview of the one file in it, and the
 * terminal panel of opening a shell.
 */
const SURFACE_COPY = {
  files: {
    sleepingDesc: 'workingPanel.files.cloudSleeping.emptyDesc',
    sleepingTitle: 'workingPanel.files.cloudSleeping.emptyTitle',
    sleepingTitleNamed: 'workingPanel.files.cloudSleeping.emptyTitleNamed',
    wakeAction: 'workingPanel.files.cloudSleeping.wakeAction',
    wakingDesc: 'workingPanel.files.cloudSleeping.wakingDesc',
  },
  localFile: {
    sleepingDesc: 'workingPanel.localFile.cloudSleeping.desc',
    sleepingTitle: 'workingPanel.localFile.cloudSleeping.title',
    sleepingTitleNamed: 'workingPanel.localFile.cloudSleeping.titleNamed',
    wakeAction: 'workingPanel.localFile.cloudSleeping.wakeAction',
    wakingDesc: 'workingPanel.localFile.cloudWaking.desc',
  },
  terminal: {
    sleepingDesc: 'terminalPanel.cloudSleeping.desc',
    sleepingTitle: 'terminalPanel.cloudSleeping.title',
    sleepingTitleNamed: 'terminalPanel.cloudSleeping.titleNamed',
    wakeAction: 'workingPanel.files.cloudSleeping.wakeAction',
    wakingDesc: 'terminalPanel.cloudWaking.desc',
  },
} as const;

export interface ManagedDeviceWakeEmptyStateProps {
  deviceName?: string;
  kind: ManagedDeviceWakeStateKind;
  /** Start (or start again) waking the machine. Omitted when retrying cannot help. */
  onRetry?: () => void;
  surface: keyof typeof SURFACE_COPY;
}

/**
 * Empty state for a device-backed surface whose machine is asleep, waking,
 * refused, slow to start, or offline. The caller centers it in its own frame.
 */
export const ManagedDeviceWakeEmptyState = memo<ManagedDeviceWakeEmptyStateProps>(
  ({ deviceName, kind, onRetry, surface }) => {
    const { t } = useTranslation('chat');
    const inRouter = useInRouterContext();
    const copy = SURFACE_COPY[surface];

    switch (kind) {
      case 'cloud-waking': {
        return (
          <Empty
            description={t(copy.wakingDesc)}
            image={<Spin size={ICON_DISPLAY_SIZE.sm} variant={'network'} />}
            title={
              deviceName
                ? t('workingPanel.localFile.cloudWaking.titleNamed', { name: deviceName })
                : t('workingPanel.localFile.cloudWaking.title')
            }
          />
        );
      }
      case 'cloud-sleeping': {
        return (
          <Empty
            description={t(copy.sleepingDesc)}
            icon={CloudIcon}
            action={
              onRetry ? (
                <Button icon={<Icon icon={CloudIcon} />} variant={'primary'} onClick={onRetry}>
                  {t(copy.wakeAction)}
                </Button>
              ) : undefined
            }
            title={
              deviceName ? t(copy.sleepingTitleNamed, { name: deviceName }) : t(copy.sleepingTitle)
            }
          />
        );
      }
      case 'cloud-wake-refused-funds':
      case 'cloud-wake-refused-quota': {
        return (
          <Empty
            action={inRouter ? <CloudWakeUpgradeAction /> : undefined}
            icon={CloudOffIcon}
            title={t(
              kind === 'cloud-wake-refused-funds'
                ? 'heteroAgent.executionTarget.wakeNoDeviceTime'
                : 'heteroAgent.executionTarget.wakeRunningLimit',
            )}
          />
        );
      }
      case 'cloud-wake-slow':
      case 'cloud-wake-failed': {
        return (
          <Empty
            icon={CloudOffIcon}
            action={
              onRetry ? (
                <Button icon={<Icon icon={RefreshCwIcon} />} onClick={onRetry}>
                  {t('workingPanel.localFile.cloudWakeRetry')}
                </Button>
              ) : undefined
            }
            title={t(
              kind === 'cloud-wake-slow'
                ? 'workingPanel.localFile.cloudWakeSlow.title'
                : 'workingPanel.localFile.cloudWakeFailed.title',
            )}
          />
        );
      }
      case 'device-offline': {
        return (
          <Empty
            description={t('workingPanel.localFile.deviceOffline.desc')}
            icon={MonitorOffIcon}
            title={t('workingPanel.localFile.deviceOffline.title')}
          />
        );
      }
    }
  },
);

ManagedDeviceWakeEmptyState.displayName = 'ManagedDeviceWakeEmptyState';
