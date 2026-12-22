'use client';

import { type DeviceListItem, isWakeableManagedDevice } from '@lobechat/types';
import { Button, Flexbox, Icon, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import {
  CloudIcon,
  FolderIcon,
  LockIcon,
  PlayIcon,
  SettingsIcon,
  SquareTerminalIcon,
  ZapIcon,
} from 'lucide-react';
import { Fragment, type ReactElement, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import {
  getManagedDeviceWakeRefusal,
  wakeManagedDeviceAndWait,
} from '@/features/ChatInput/ControlBar/reconnectDevice';
import { useDeviceMetricSeries } from '@/features/DeviceManager/DeviceHealth/shared';
import UsageMeter, {
  UsageMeterGroup,
  UsageMeterSkeleton,
} from '@/features/DeviceManager/DeviceHealth/UsageMeter';
import { latestUsageView } from '@/features/DeviceManager/DeviceHealth/viewState';
import {
  getManagedDeviceStatus,
  managedStatusBackground,
  managedStatusColor,
  managedStatusLabelKey,
  presenceDotColor,
} from '@/features/DeviceManager/managedDeviceStatus';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { deviceService } from '@/services/device';
import { useDeviceList } from '@/store/device';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';
import { formatSize } from '@/utils/format';

const styles = stylex.create({
  card: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    overflow: 'hidden',
  },
  code: {
    color: cssVar.colorText,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  footer: {
    backgroundColor: cssVar.colorFillQuaternary,
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    paddingBlock: 12,
    paddingInline: densityTokens['--lobe-density-card-padding'],
    fontSize: 12,
  },
  header: {
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  iconTile: {
    alignItems: 'center',
    backgroundColor: cssVar.colorInfoBg,
    borderRadius: 10,
    color: cssVar.colorInfo,
    display: 'flex',
    flexShrink: 0,
    height: 40,
    justifyContent: 'center',
    width: 40,
  },
  metaSection: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    paddingBlock: 14,
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  noteIcon: {
    color: cssVar.colorTextTertiary,
    flexShrink: 0,
    marginBlockStart: 2,
  },
  statusDot: {
    borderRadius: '50%',
    flexShrink: 0,
    height: 6,
    width: 6,
  },
  statusPill: {
    alignItems: 'center',
    borderRadius: 999,
    display: 'inline-flex',
    fontSize: 12,
    fontWeight: 500,
    gap: 6,
    paddingBlock: 2,
    paddingInline: 8,
  },
  switcherBar: {
    backgroundColor: cssVar.colorFillQuaternary,
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    paddingBlock: 10,
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  switcherChip: {
    alignItems: 'center',
    backgroundColor: {
      ':hover': cssVar.colorFillTertiary,
      'default': 'transparent',
    },
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    color: cssVar.colorTextSecondary,
    cursor: 'pointer',
    display: 'inline-flex',
    fontSize: 12,
    fontWeight: 500,
    gap: 6,
    maxWidth: 200,
    paddingBlock: 4,
    paddingInline: 10,
  },
  switcherChipActive: {
    backgroundColor: {
      ':hover': cssVar.colorInfoBgHover,
      'default': cssVar.colorInfoBg,
    },
    borderColor: cssVar.colorInfo,
    color: cssVar.colorText,
  },
  switcherChipDisabled: {
    cursor: 'not-allowed',
    opacity: 0.5,
  },
  switcherChipLocked: {
    borderStyle: 'dashed',
    color: cssVar.colorTextTertiary,
  },
  switcherChipLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

interface CloudMachineSummaryCardProps {
  /** Optional business slot for creating another cloud machine (Cloud build). */
  createAction?: ReactNode;
  device: DeviceListItem;
  /** All cloud machines in the pool; renders a compact switcher strip only when > 1. */
  devices?: DeviceListItem[];
  isDeviceDisabled?: (device: DeviceListItem) => boolean;
  isDeviceLocked?: (device: DeviceListItem) => boolean;
  onSelectDevice?: (deviceId: string) => void;
  renderLockedDevice?: (device: DeviceListItem, trigger: ReactElement) => ReactNode;
}

/**
 * Unified card for the Cloud Machine currently bound to an Agent:
 * optional compact multi-machine switcher, live/sleeping presence, quick
 * wake/terminal/manage actions, and hardware & working-directory metrics.
 */
const CloudMachineSummaryCard = ({
  createAction,
  device,
  devices,
  isDeviceDisabled,
  isDeviceLocked,
  onSelectDevice,
  renderLockedDevice,
}: CloudMachineSummaryCardProps) => {
  const { t } = useTranslation(['setting', 'chat']);
  const navigate = useWorkspaceAwareNavigate();
  const { mutate: refreshDevices } = useDeviceList();
  const { data, error } = useDeviceMetricSeries(device.deviceId, device.scope);
  const [waking, setWaking] = useState(false);

  const channels = device.channels ?? [];
  const online = channels.length > 0;
  const managedStatus = getManagedDeviceStatus(device);
  const wakeable = isWakeableManagedDevice(device);
  const usage = latestUsageView({ data, error });
  const hasMultiple = (devices?.length ?? 0) > 1;

  const displayName = device.friendlyName || device.hostname || device.deviceId;
  const cores = data?.cpuCount ?? null;
  const memoryTotal = data?.memoryTotalBytes ?? null;
  const diskTotal = data?.diskTotalBytes ?? null;

  const specParts = [
    cores ? t('devices.detail.cores', { count: cores }) : null,
    memoryTotal ? formatSize(memoryTotal) : null,
    diskTotal ? formatSize(diskTotal) : null,
  ].filter(Boolean);

  // Build subtitle without duplicating the status word already shown in the pill.
  const connectionPart = online
    ? t('devices.channel.connected', {
        time: dayjs(channels[0]?.connectedAt ?? device.lastSeen).fromNow(),
      })
    : device.onlineUnknown
      ? t('devices.status.checking')
      : managedStatus === 'sleeping'
        ? null
        : !managedStatus
          ? t('devices.lastSeen', { time: dayjs(device.lastSeen).fromNow() })
          : null;

  const subtitle = [connectionPart, ...specParts].filter(Boolean).join(' · ');

  const handleWake = async () => {
    setWaking(true);
    try {
      const outcome = await wakeManagedDeviceAndWait(device, {
        refreshDevices,
        wakeManagedDevice: (input) => deviceService.wakeManagedDevice(input),
      });
      if (outcome === 'starting') {
        toast.info(t('chat:heteroAgent.executionTarget.wakeStarting'));
      }
    } catch (err) {
      const refusal = getManagedDeviceWakeRefusal(err);
      if (refusal === 'funds' || refusal === 'quota') {
        toast.error({
          actions: [
            {
              label: t('chat:heteroAgent.executionTarget.wakeUpgradeAction'),
              onClick: () => navigate('/settings/usage'),
            },
          ],
          duration: 8000,
          title: t(
            refusal === 'funds'
              ? 'chat:heteroAgent.executionTarget.wakeNoDeviceTime'
              : 'chat:heteroAgent.executionTarget.wakeRunningLimit',
          ),
        });
      } else {
        toast.error(t('chat:heteroAgent.executionTarget.wakeFailed'));
      }
    } finally {
      setWaking(false);
    }
  };

  return (
    <Flexbox {...stylex.props(styles.card)}>
      {hasMultiple && devices && (
        <Flexbox
          horizontal
          align={'center'}
          gap={8}
          justify={'space-between'}
          wrap={'wrap'}
          {...stylex.props(styles.switcherBar)}
        >
          <Flexbox horizontal align={'center'} gap={6} role={'radiogroup'} wrap={'wrap'}>
            {devices.map((item) => {
              const selected = item.deviceId === device.deviceId;
              const disabled = isDeviceDisabled?.(item) ?? false;
              const locked = !disabled && !!renderLockedDevice && !!isDeviceLocked?.(item);
              const itemStatus = getManagedDeviceStatus(item);
              const itemOnline = (item.channels ?? []).length > 0;
              const label = item.friendlyName || item.hostname || item.deviceId;

              const chip = (
                <button
                  aria-checked={selected}
                  disabled={disabled}
                  key={item.deviceId}
                  role={'radio'}
                  type={'button'}
                  {...stylex.props(
                    styles.switcherChip,
                    selected && styles.switcherChipActive,
                    disabled && styles.switcherChipDisabled,
                    locked && styles.switcherChipLocked,
                  )}
                  onClick={() => {
                    if (disabled || selected || locked) return;
                    onSelectDevice?.(item.deviceId);
                  }}
                >
                  <span
                    aria-hidden
                    {...sx(styles.statusDot, {
                      backgroundColor: presenceDotColor(itemStatus, itemOnline),
                    })}
                  />
                  <span {...stylex.props(styles.switcherChipLabel)}>{label}</span>
                  {locked && <Icon icon={LockIcon} />}
                </button>
              );

              return locked ? (
                <Fragment key={item.deviceId}>{renderLockedDevice(item, chip)}</Fragment>
              ) : (
                chip
              );
            })}
          </Flexbox>
          <Flexbox horizontal align={'center'} gap={8}>
            {createAction}
            <Button size={'small'} type={'text'} onClick={() => navigate('/settings/devices')}>
              {t('settingAgent.envPage.cloud.manageAction')}
            </Button>
          </Flexbox>
        </Flexbox>
      )}

      <Flexbox
        horizontal
        align={'center'}
        gap={12}
        justify={'space-between'}
        wrap={'wrap'}
        {...stylex.props(styles.header)}
      >
        <Flexbox horizontal align={'center'} flex={1} gap={12} style={{ minWidth: 200 }}>
          <span {...stylex.props(styles.iconTile)}>
            <Icon icon={CloudIcon} size={ICON_SIZE.xl} />
          </span>
          <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
            <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
              <Text ellipsis fontSize={15} weight={600}>
                {displayName}
              </Text>
              <span
                {...sx(styles.statusPill, {
                  backgroundColor: managedStatus
                    ? managedStatusBackground[managedStatus]
                    : online
                      ? 'var(--lobe-color-success-bg)'
                      : 'var(--lobe-color-fill-tertiary)',
                  color: managedStatus
                    ? managedStatusColor[managedStatus]
                    : online
                      ? 'var(--lobe-color-success)'
                      : 'var(--lobe-color-text-secondary)',
                })}
              >
                <span
                  aria-hidden
                  {...sx(styles.statusDot, {
                    backgroundColor: presenceDotColor(managedStatus, online),
                  })}
                />
                {managedStatus
                  ? t(managedStatusLabelKey[managedStatus])
                  : online
                    ? t('devices.status.online')
                    : t('devices.status.offline')}
              </span>
            </Flexbox>
            {subtitle && (
              <Text fontSize={12} type={'secondary'}>
                {subtitle}
              </Text>
            )}
          </Flexbox>
        </Flexbox>

        <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
          {wakeable && (
            <Button
              icon={<Icon icon={PlayIcon} />}
              loading={waking}
              size={'small'}
              variant={'primary'}
              onClick={() => void handleWake()}
            >
              {t('settingAgent.envPage.cloud.wakeNow')}
            </Button>
          )}
          <Button
            icon={<Icon icon={SquareTerminalIcon} />}
            size={'small'}
            onClick={() => navigate(`/settings/devices/${device.deviceId}?tab=terminal`)}
          >
            {t('settingAgent.envPage.cloud.openTerminal')}
          </Button>
          <Button
            icon={<Icon icon={SettingsIcon} />}
            size={'small'}
            onClick={() => navigate(`/settings/devices/${device.deviceId}`)}
          >
            {t('settingAgent.envPage.cloud.manageDetail')}
          </Button>
          {!hasMultiple && createAction}
        </Flexbox>
      </Flexbox>

      {(online || device.defaultCwd) && (
        <Flexbox gap={12} {...stylex.props(styles.metaSection)}>
          {device.defaultCwd && (
            <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
              <Flexbox horizontal align={'center'} gap={6} style={{ flex: 'none', fontSize: 12 }}>
                <Icon icon={FolderIcon} style={{ color: 'var(--lobe-color-text-tertiary)' }} />
                <Text fontSize={12} type={'secondary'}>
                  {t('devices.card.workingDir')}
                </Text>
              </Flexbox>
              <span title={device.defaultCwd} {...stylex.props(styles.code)}>
                {device.defaultCwd}
              </span>
            </Flexbox>
          )}
          {online &&
            (usage.loading ? (
              <UsageMeterGroup loading>
                <UsageMeterSkeleton />
                <UsageMeterSkeleton />
              </UsageMeterGroup>
            ) : (
              <UsageMeterGroup>
                <UsageMeter label={t('devices.card.cpuUsage')} value={usage.latest?.cpuPercent} />
                <UsageMeter
                  label={t('devices.card.memoryUsage')}
                  value={usage.latest?.memoryPercent}
                />
                {usage.reportsDisk && (
                  <UsageMeter
                    label={t('devices.card.diskUsage')}
                    value={usage.latest?.diskPercent}
                  />
                )}
              </UsageMeterGroup>
            ))}
        </Flexbox>
      )}

      {wakeable && (
        <Flexbox horizontal align={'flex-start'} gap={8} {...stylex.props(styles.footer)}>
          <Icon icon={ZapIcon} {...stylex.props(styles.noteIcon)} />
          <Text fontSize={12} type={'secondary'}>
            {t('settingAgent.envPage.cloud.sleepingNote')}
          </Text>
        </Flexbox>
      )}
    </Flexbox>
  );
};

export default CloudMachineSummaryCard;
