'use client';

import {
  type DeviceListItem,
  type DeviceMetricSeries,
  isManagedCloudDevice,
} from '@lobechat/types';
import { ActionIcon, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CloudIcon, SettingsIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { DeviceRunningSummaryValue } from '@/features/DeviceManager/DeviceActivity/RunningUsers';
import { useDeviceMetricSeries } from '@/features/DeviceManager/DeviceHealth/shared';
import UsageMeter, {
  UsageMeterGroup,
  UsageMeterSkeleton,
} from '@/features/DeviceManager/DeviceHealth/UsageMeter';
import { latestUsageView } from '@/features/DeviceManager/DeviceHealth/viewState';
import { getDeviceIcon, getPlatformLabel } from '@/features/DeviceManager/getDeviceIcon';
import ManagedDeviceBadge from '@/features/DeviceManager/ManagedDeviceBadge';
import {
  getManagedDeviceStatus,
  presenceDotColor,
} from '@/features/DeviceManager/managedDeviceStatus';
import { useDeviceActivityText } from '@/features/DeviceManager/useDeviceActivityText';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useDensityTokens } from '@/styles/density';
import { densityTokens, sidebarRow } from '@/styles/density.stylex';

import { SidebarRowSkeleton } from '../DeferredSkeleton';
import { sectionProps } from './sectionStyles';
import { useBoundDevice } from './useBoundDevice';

const styles = stylex.create({
  body: { paddingBlock: '4px', paddingInline: '6px' },
  code: {
    overflow: 'hidden',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  infoGrid: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
    gap: densityTokens['--lobe-density-content-gap'],
  },
  name: {
    overflow: 'hidden',
    fontSize: sidebarRow.textFontSize,
    fontWeight: 600,
    lineHeight: sidebarRow.textLineHeight,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  presence: { flex: 'none', width: '6px', height: '6px', borderRadius: '50%' },
  sub: {
    overflow: 'hidden',
    fontSize: '12px',
    lineHeight: '18px',
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  tile: {
    display: 'grid',
    flexShrink: 0,
    placeItems: 'center',
    width: sidebarRow.iconBox,
    height: sidebarRow.iconBox,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: sidebarRow.radius,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
});

interface DeviceStatusSectionProps {
  /** Polls the device's presence and CPU / memory / disk series only while the Overview is on screen. */
  active: boolean;
  deviceId: string;
}

/**
 * The device the topic runs on, as its device card shows it: presence,
 * hostname, running topics and the latest CPU / memory / disk usage. Answers "is the
 * machine doing this work healthy and busy?" without leaving the conversation.
 */
const DeviceStatusSection = memo<DeviceStatusSectionProps>(({ active, deviceId }) => {
  const { t } = useTranslation('chat');
  const bound = useBoundDevice(deviceId, active);
  const device = bound.status === 'ready' ? bound.device : undefined;
  const { data, error } = useDeviceMetricSeries(deviceId, device?.scope, active && !!device);

  if (bound.status === 'loading')
    return (
      <Flexbox {...sectionProps()}>
        <SidebarRowSkeleton rows={2} />
      </Flexbox>
    );

  // A failed read is not a removed device: say so and offer a retry.
  if (bound.status === 'error')
    return (
      <Flexbox {...sectionProps()}>
        <AsyncError
          align={'start'}
          title={t('workingPanel.overview.deviceError')}
          variant={'inline'}
          onRetry={bound.retry}
        />
      </Flexbox>
    );

  // Removed, or not visible in this workspace: nothing to describe.
  if (!device) return null;

  return <DeviceStatusContent data={data} device={device} error={error} />;
});

DeviceStatusSection.displayName = 'OverviewDeviceStatusSection';

interface DeviceStatusContentProps {
  data?: DeviceMetricSeries;
  device: DeviceListItem;
  error?: unknown;
}

const DeviceStatusContent = ({ data, device, error }: DeviceStatusContentProps) => {
  const { t } = useTranslation('setting');
  const { t: tChat } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const activityText = useDeviceActivityText(device);
  const tokens = useDensityTokens();
  const online = (device.channels ?? []).length > 0;
  const isManaged = isManagedCloudDevice(device);
  const managedStatus = getManagedDeviceStatus(device);
  const usage = latestUsageView({ data, error });
  const platformLabel = getPlatformLabel(device.platform, device.architecture, device.metadata);
  const displayName = device.friendlyName || device.hostname || device.deviceId;

  return (
    <Flexbox {...sectionProps()} data-testid={'overview-device-status'}>
      <Flexbox className={stylex.props(styles.body).className} gap={tokens.contentGap}>
        <Flexbox horizontal align={'center'} gap={tokens.gap}>
          <span {...stylex.props(styles.tile)}>
            {isManaged ? (
              <Icon icon={CloudIcon} size={tokens.smallIconSize} />
            ) : (
              getDeviceIcon(device.platform, tokens.smallIconSize)
            )}
          </span>
          <Flexbox flex={1} gap={1} style={{ minWidth: 0 }}>
            <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
              <span {...stylex.props(styles.name)} title={displayName}>
                {displayName}
              </span>
              {isManaged && <ManagedDeviceBadge />}
            </Flexbox>
            <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
              <span
                aria-hidden
                className={stylex.props(styles.presence).className}
                style={{ background: presenceDotColor(managedStatus, online) }}
              />
              <span {...stylex.props(styles.sub)} title={activityText}>
                {platformLabel ? `${activityText} · ${platformLabel}` : activityText}
              </span>
            </Flexbox>
          </Flexbox>
          <ActionIcon
            data-testid={'overview-device-detail'}
            icon={SettingsIcon}
            size={'small'}
            title={tChat('workingPanel.overview.deviceDetail')}
            onClick={() => navigate(`/settings/devices/${encodeURIComponent(device.deviceId)}`)}
          />
        </Flexbox>

        <div {...stylex.props(styles.infoGrid)}>
          <Flexbox gap={2} style={{ minWidth: 0 }}>
            <Text fontSize={12} type={'secondary'}>
              {t('devices.card.hostname')}
            </Text>
            <span {...stylex.props(styles.code)} title={device.hostname ?? undefined}>
              {device.hostname || '—'}
            </span>
          </Flexbox>
          <Flexbox gap={2} style={{ minWidth: 0 }}>
            <Text fontSize={12} type={'secondary'}>
              {t('devices.card.runningTopics')}
            </Text>
            <DeviceRunningSummaryValue
              deviceId={device.deviceId}
              online={online || Boolean(device.onlineUnknown)}
            />
          </Flexbox>
        </div>

        {usage.loading ? (
          <UsageMeterGroup loading>
            <UsageMeterSkeleton />
            <UsageMeterSkeleton />
          </UsageMeterGroup>
        ) : (
          <UsageMeterGroup>
            <UsageMeter label={t('devices.card.cpuUsage')} value={usage.latest?.cpuPercent} />
            <UsageMeter label={t('devices.card.memoryUsage')} value={usage.latest?.memoryPercent} />
            {usage.reportsDisk && (
              <UsageMeter label={t('devices.card.diskUsage')} value={usage.latest?.diskPercent} />
            )}
          </UsageMeterGroup>
        )}
      </Flexbox>
    </Flexbox>
  );
};

export default DeviceStatusSection;
