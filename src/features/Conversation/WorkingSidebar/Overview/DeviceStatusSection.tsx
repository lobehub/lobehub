'use client';

import {
  type DeviceListItem,
  type DeviceMetricSeries,
  isManagedCloudDevice,
} from '@lobechat/types';
import { ActionIcon, CopyButton, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CloudIcon, SettingsIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import TailMarquee from '@/components/TailMarquee';
import { ICON_SIZE } from '@/const/iconSize';
import { DeviceRunningSummaryValue } from '@/features/DeviceManager/DeviceActivity/RunningUsers';
import { useDeviceMetricSeries } from '@/features/DeviceManager/DeviceHealth/shared';
import UsageMeter, {
  UsageMeterGroup,
  UsageMeterSkeleton,
} from '@/features/DeviceManager/DeviceHealth/UsageMeter';
import { latestUsageView } from '@/features/DeviceManager/DeviceHealth/viewState';
import { getDeviceIcon, getPlatformLabel } from '@/features/DeviceManager/getDeviceIcon';
import {
  getManagedDeviceStatus,
  type ManagedDeviceStatus,
  presenceDotColor,
} from '@/features/DeviceManager/managedDeviceStatus';
import { useDeviceActivityText } from '@/features/DeviceManager/useDeviceActivityText';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useDensityTokens } from '@/styles/density';
import { sidebarRow } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { SidebarRowSkeleton } from '../DeferredSkeleton';
import { overviewLayout } from './layout.stylex';
import { RemoteViewRow } from './RemoteViewRow';
import { sectionProps } from './sectionStyles';
import { useBoundDevice } from './useBoundDevice';

/** Device tile: sized to the two-line name + status block beside it. */
const TILE_SIZE = 36;
const TILE_ICON_SIZE = ICON_SIZE.lg;

const styles = stylex.create({
  body: { paddingBlock: '4px', paddingInline: overviewLayout.inline },
  cloudBadge: {
    position: 'absolute',
    insetInlineEnd: '-5px',
    insetBlockEnd: '-5px',
    display: 'grid',
    placeItems: 'center',
    width: '16px',
    height: '16px',
    borderRadius: '50%',
    color: cssVar.colorInfo,
    backgroundColor: cssVar.colorInfoBg,
    backgroundImage: 'none',
    boxShadow: `0 0 0 2px ${cssVar.colorBgContainer}`,
  },
  // Starts the label column on the row icons' glyph edge, not their box edge.
  meters: {
    paddingInlineStart: `calc((${sidebarRow.iconBox} - ${sidebarRow.iconSize}) / 2)`,
  },
  host: {
    overflow: 'hidden',
    display: 'flex',
    alignItems: 'center',
    minWidth: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    lineHeight: '20px',
  },
  name: {
    overflow: 'hidden',
    fontSize: sidebarRow.textFontSize,
    fontWeight: 600,
    lineHeight: sidebarRow.textLineHeight,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  presence: {
    position: 'absolute',
    insetInlineEnd: '-3px',
    insetBlockStart: '-3px',
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    boxShadow: `0 0 0 2px ${cssVar.colorBgContainer}`,
  },
  rowEnd: { display: 'flex', justifyContent: 'flex-end' },
  sub: {
    overflow: 'hidden',
    fontSize: '12px',
    lineHeight: '18px',
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  tile: {
    position: 'relative',
    display: 'grid',
    flexShrink: 0,
    placeItems: 'center',
    width: `${TILE_SIZE}px`,
    height: `${TILE_SIZE}px`,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: sidebarRow.radius,
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
});

/**
 * Text color of the status line while a managed device is between states or
 * broken. Settled states keep the quiet tertiary color.
 */
const statusTextColor: Partial<Record<ManagedDeviceStatus, string>> = {
  failed: cssVar.colorErrorText,
  starting: cssVar.colorWarningText,
  stopping: cssVar.colorInfoText,
};

interface DeviceStatusSectionProps {
  /** Polls the device's presence and CPU / memory / disk series only while the Overview is on screen. */
  active: boolean;
  deviceId: string;
  engine?: 'go-v1';
}

/**
 * The device the topic runs on, as its device card shows it: presence,
 * hostname, running topics and the latest CPU / memory / disk usage. Answers "is the
 * machine doing this work healthy and busy?" without leaving the conversation.
 */
const DeviceStatusSection = memo<DeviceStatusSectionProps>(({ active, deviceId, engine }) => {
  const { t } = useTranslation('chat');
  const bound = useBoundDevice(deviceId, active, engine);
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
  const identityLabel = [isManaged && t('devices.managed.badge'), platformLabel]
    .filter(Boolean)
    .join(' · ');

  // A connected, settled device needs no status words: the green dot says it.
  // The line then names the machine (cloud / OS / arch) and only speaks up
  // again while the device is starting, stopping, failed, offline or checking.
  const settled = online && !managedStatus && !device.onlineUnknown;
  const subText = settled && identityLabel ? identityLabel : activityText;
  const subColor = managedStatus ? statusTextColor[managedStatus] : undefined;

  // A cloud device that has not connected yet has not reported its OS.
  const tileIcon =
    isManaged && !device.platform ? (
      <Icon icon={CloudIcon} size={TILE_ICON_SIZE} />
    ) : (
      getDeviceIcon(device.platform, TILE_ICON_SIZE)
    );

  return (
    <Flexbox {...sectionProps()} data-testid={'overview-device-status'}>
      <Flexbox className={stylex.props(styles.body).className} gap={tokens.contentGap}>
        <Flexbox horizontal align={'center'} gap={tokens.gap}>
          <span
            {...stylex.props(styles.tile)}
            data-testid={'overview-device-tile'}
            title={identityLabel || undefined}
          >
            {tileIcon}
            <span
              aria-hidden
              className={stylex.props(styles.presence).className}
              style={{ background: presenceDotColor(managedStatus, online) }}
            />
            {isManaged && (
              <Tooltip title={t('devices.managed.badgeTooltip')}>
                <span {...stylex.props(styles.cloudBadge)} data-testid={'overview-device-cloud'}>
                  <Icon icon={CloudIcon} size={ICON_SIZE.xxs} />
                </span>
              </Tooltip>
            )}
          </span>
          <Flexbox flex={1} gap={1} style={{ minWidth: 0 }}>
            <span {...stylex.props(styles.name)} title={displayName}>
              {displayName}
            </span>
            <span
              data-testid={'overview-device-sub'}
              title={activityText}
              {...sx(styles.sub, subColor ? { color: subColor } : undefined)}
            >
              {subText}
            </span>
          </Flexbox>
          <ActionIcon
            data-testid={'overview-device-detail'}
            icon={SettingsIcon}
            size={'small'}
            title={tChat('workingPanel.overview.deviceDetail')}
            onClick={() => navigate(`/settings/devices/${encodeURIComponent(device.deviceId)}`)}
          />
        </Flexbox>

        {/* Hostname and running topics share the meters' grid, so every label
            sits in one column and every value starts on one line. */}
        <div {...stylex.props(styles.meters)}>
          <UsageMeterGroup loading={usage.loading}>
            <Text fontSize={13} style={{ whiteSpace: 'nowrap' }} type={'secondary'}>
              {t('devices.card.hostname')}
            </Text>
            <span {...stylex.props(styles.host)} data-testid={'overview-device-hostname'}>
              {device.hostname ? (
                <TailMarquee anchor={'head'} edge={'blur'}>
                  {device.hostname}
                </TailMarquee>
              ) : (
                '—'
              )}
            </span>
            <span {...stylex.props(styles.rowEnd)}>
              {device.hostname && (
                <CopyButton
                  content={device.hostname}
                  data-testid={'overview-device-hostname-copy'}
                  size={'small'}
                />
              )}
            </span>

            <Text fontSize={13} style={{ whiteSpace: 'nowrap' }} type={'secondary'}>
              {t('devices.card.runningTopics')}
            </Text>
            <DeviceRunningSummaryValue
              deviceId={device.deviceId}
              online={online || Boolean(device.onlineUnknown)}
            />
            <span />

            {usage.loading ? (
              <>
                <UsageMeterSkeleton />
                <UsageMeterSkeleton />
              </>
            ) : (
              <>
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
              </>
            )}
          </UsageMeterGroup>
        </div>
      </Flexbox>
      <RemoteViewRow device={device} />
    </Flexbox>
  );
};

export default DeviceStatusSection;
