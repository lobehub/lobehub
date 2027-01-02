'use client';

import {
  type DeviceListItem,
  type DeviceMetricSeries,
  isManagedCloudDevice,
} from '@lobechat/types';
import { CopyButton, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CloudIcon, SettingsIcon } from 'lucide-react';
import { memo, useState } from 'react';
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
import { sidebarRow } from '@/styles/density.stylex';
import { motionTokens } from '@/styles/motion.stylex';
import { sx } from '@/styles/sx';

import { SidebarRowSkeleton } from '../DeferredSkeleton';
import { overviewLayout } from './layout.stylex';
import { pickUsageAlert } from './overviewData';
import { ChevronRight, OverviewRow } from './OverviewRow';
import { RemoteViewRow } from './RemoteViewRow';
import { useBoundDevice } from './useBoundDevice';

const TILE_ICON_SIZE = ICON_SIZE.md;

const USAGE_ALERT_KEYS = {
  cpu: 'workingPanel.overview.device.usageAlert.cpu',
  disk: 'workingPanel.overview.device.usageAlert.disk',
  memory: 'workingPanel.overview.device.usageAlert.memory',
} as const;

const styles = stylex.create({
  body: { paddingBlock: '4px', paddingInline: overviewLayout.inline },
  chip: {
    flexShrink: 0,
    paddingInline: '6px',
    borderRadius: '4px',
    fontSize: '11px',
    fontWeight: 500,
    lineHeight: '20px',
    color: cssVar.colorWarningText,
    backgroundColor: cssVar.colorWarningBg,
    backgroundImage: 'none',
  },
  chipCritical: { color: cssVar.colorErrorText, backgroundColor: cssVar.colorErrorBg },
  // The meters open under the row with the same spring as the rest of the Overview.
  details: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gridTemplateRows: '0fr',
    opacity: 0,
    transitionProperty: 'grid-template-rows, opacity',
    transitionDuration: {
      'default': `${motionTokens.springNoBounceDuration}, 220ms`,
      '@media (prefers-reduced-motion: reduce)': '0s',
    },
    transitionTimingFunction: `${motionTokens.springNoBounce}, ease`,
  },
  detailsClip: { minWidth: 0, minHeight: 0, overflowY: 'clip' },
  detailsOpen: { gridTemplateRows: '1fr', opacity: 1 },
  subText: {
    overflow: 'hidden',
    maxWidth: '120px',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  cloudBadge: {
    position: 'absolute',
    insetInlineEnd: '-7px',
    insetBlockEnd: '-7px',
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
  name: { color: cssVar.colorText },
  presence: {
    position: 'absolute',
    insetInlineEnd: '-3px',
    insetBlockStart: '-2px',
    width: '7px',
    height: '7px',
    borderRadius: '50%',
    boxShadow: `0 0 0 2px ${cssVar.colorBgContainer}`,
  },
  rowEnd: { display: 'flex', justifyContent: 'flex-end' },
  tile: {
    position: 'relative',
    display: 'grid',
    placeItems: 'center',
    color: cssVar.colorTextSecondary,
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
      <Flexbox>
        <SidebarRowSkeleton rows={2} />
      </Flexbox>
    );

  // A failed read is not a removed device: say so and offer a retry.
  if (bound.status === 'error')
    return (
      <Flexbox>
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

/**
 * One row names the machine and says only what needs attention (a state change, a resource
 * running out); the hostname, running topics and the CPU / memory / disk meters open under it.
 */
const DeviceStatusContent = ({ data, device, error }: DeviceStatusContentProps) => {
  const { t } = useTranslation('setting');
  const { t: tChat } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const activityText = useDeviceActivityText(device);
  const [expanded, setExpanded] = useState(false);
  const online = (device.channels ?? []).length > 0;
  const isManaged = isManagedCloudDevice(device);
  const managedStatus = getManagedDeviceStatus(device);
  const usage = latestUsageView({ data, error });
  const alert = usage.loading ? undefined : pickUsageAlert(usage.latest, usage.reportsDisk);
  const platformLabel = getPlatformLabel(device.platform, device.architecture, device.metadata);
  const displayName = device.friendlyName || device.hostname || device.deviceId;
  const identityLabel = [isManaged && t('devices.managed.badge'), platformLabel]
    .filter(Boolean)
    .join(' · ');

  // A connected, settled device needs no status words: the green dot says it, and the
  // tile's tooltip names the OS. The row speaks up only while the device is starting,
  // stopping, failed, offline or checking, so the name keeps the room.
  const settled = online && !managedStatus && !device.onlineUnknown;
  const subText = settled ? undefined : activityText;
  const subColor = managedStatus ? statusTextColor[managedStatus] : undefined;

  // A cloud device that has not connected yet has not reported its OS.
  const tileIcon =
    isManaged && !device.platform ? (
      <Icon icon={CloudIcon} size={TILE_ICON_SIZE} />
    ) : (
      getDeviceIcon(device.platform, TILE_ICON_SIZE)
    );

  return (
    <Flexbox data-testid={'overview-device-status'} gap={1}>
      <OverviewRow
        interactive
        title={displayName}
        value={<span {...stylex.props(styles.name)}>{displayName}</span>}
        iconNode={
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
        }
        trailing={
          <>
            {alert && (
              <span
                data-testid={'overview-device-alert'}
                {...stylex.props(styles.chip, alert.level === 'critical' && styles.chipCritical)}
              >
                {tChat(USAGE_ALERT_KEYS[alert.metric], { percent: alert.percent })}
              </span>
            )}
            {subText && (
              <span
                data-testid={'overview-device-sub'}
                title={activityText}
                {...sx(styles.subText, subColor ? { color: subColor } : undefined)}
              >
                {subText}
              </span>
            )}
            <ChevronRight rotated={expanded} />
          </>
        }
        onClick={() => setExpanded((value) => !value)}
      />

      <div
        {...stylex.props(styles.details, expanded && styles.detailsOpen)}
        aria-hidden={!expanded}
        inert={!expanded}
      >
        <div {...stylex.props(styles.detailsClip)}>
          {/* Hostname and running topics share the meters' grid, so every label
              sits in one column and every value starts on one line. */}
          <div {...stylex.props(styles.body)}>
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
                    <UsageMeter
                      label={t('devices.card.cpuUsage')}
                      value={usage.latest?.cpuPercent}
                    />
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
          </div>
          <OverviewRow
            icon={SettingsIcon}
            testId={'overview-device-detail'}
            trailing={<ChevronRight />}
            value={tChat('workingPanel.overview.deviceDetail')}
            onClick={() => navigate(`/settings/devices/${encodeURIComponent(device.deviceId)}`)}
          />
        </div>
      </div>
      <RemoteViewRow device={device} />
    </Flexbox>
  );
};

export default DeviceStatusSection;
