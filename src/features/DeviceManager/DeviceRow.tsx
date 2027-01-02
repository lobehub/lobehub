'use client';

import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';
import { deviceClientKinds } from '@lobechat/utils/deviceLabel';
import { ActionIcon, Button, DropdownMenu, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useInViewport } from 'ahooks';
import { CloudIcon, MoreHorizontalIcon, ScreenShareIcon } from 'lucide-react';
import { memo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { WorkspaceAdminCloudDeviceGovernance } from '@/business/client/hooks/useWorkspaceAdminCloudDevices';
import UserAvatar from '@/components/UserAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import { useRemoteView } from '@/features/DeviceStreaming/useRemoteView';

import { getDeviceCardViewState } from './deviceCardActions';
import { deviceMetaParts } from './deviceCardMeta';
import { useDeviceMetricSeries } from './DeviceHealth/shared';
import { currentUsage } from './DeviceHealth/viewState';
import DeviceLoadText from './DeviceLoadText';
import DeviceRowTags from './DeviceRowTags';
import { getDeviceIcon } from './getDeviceIcon';
import { formatManagedDeviceSpec } from './managedDeviceSpec';
import { getManagedDeviceStatus, presenceDotColor } from './managedDeviceStatus';
import { useDeviceActivityText } from './useDeviceActivityText';
import { useDeviceMenuItems } from './useDeviceMenuItems';

const styles = stylex.create({
  icon: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    color: cssVar.colorTextSecondary,
  },
  iconOffline: { color: cssVar.colorTextQuaternary },
  presence: { flex: 'none', width: '8px', height: '8px', borderRadius: '50%' },
  row: {
    cursor: 'pointer',
    minHeight: '64px',
    paddingBlock: '12px',
    paddingInline: '16px',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
    backgroundImage: { 'default': null, ':hover': 'none' },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '-2px' },
  },
  rowReadOnly: { cursor: 'default' },
  status: { flex: 'none', width: '240px', minWidth: '0' },
});

interface DeviceRowProps {
  /** Workspace admin governance metadata & limited actions for managed cloud devices. */
  adminGovernance?: WorkspaceAdminCloudDeviceGovernance;
  device: DeviceListItem;
  /** Id fragment shown beside the name when another device shares it. */
  idFragment?: string;
  isCurrent?: boolean;
  /** Open this device's detail page (omitted for admin governance-only private devices). */
  onOpen?: () => void;
}

/**
 * One device in the list: what it is, whether it is up and how loaded, and the
 * one thing to do with it now (remote view). Everything else is in its menu
 * or on its detail page.
 */
const DeviceRow = memo<DeviceRowProps>(
  ({ adminGovernance, device, idFragment, isCurrent, onOpen }) => {
    const isGovernanceOnly = !!adminGovernance?.governanceOnly;
    const isManaged = isManagedCloudDevice(device);
    const online = !isGovernanceOnly && (device.channels ?? []).length > 0;
    const rowRef = useRef<HTMLDivElement>(null);
    // Rows are not virtualized; only visible online rows poll live metrics.
    const [inViewport] = useInViewport(rowRef);
    const { data } = useDeviceMetricSeries(device.deviceId, device.scope, !!inViewport && online);
    const { t } = useTranslation('setting');
    const { t: tCommon } = useTranslation('common');
    const { t: tDevice } = useTranslation('device');
    const remoteView = useRemoteView(device);
    const activityText = useDeviceActivityText(device);
    const menuItems = useDeviceMenuItems({ adminGovernance, device, isCurrent, online });

    const managedStatus = getManagedDeviceStatus(device);
    const { displayName, hasDistinctHostname } = getDeviceCardViewState({
      device,
      managedStatus,
      online,
      usageLoading: false,
    });
    const freshUsage = online && !managedStatus ? currentUsage(data) : null;
    const freshDiskPercent = freshUsage ? (data?.points.at(-1)?.diskPercent ?? null) : null;

    const enrollerName =
      device.enroller?.fullName ||
      device.enroller?.username ||
      t('workspaceSetting.devices.unknownEnroller');
    const managedSpecLabel = isManaged
      ? formatManagedDeviceSpec(device.managedSpec, {
          formatCores: (count) => t('devices.spec.cores', { count }),
          formatGiB: (count) => t('devices.spec.gib', { count }),
        })
      : undefined;
    const sharedWorkspaces = device.scope === 'personal' ? (device.sharedWorkspaces ?? []) : [];
    const metaText = isGovernanceOnly
      ? managedSpecLabel
      : [
          ...deviceMetaParts({ device, hasDistinctHostname, idFragment, managedSpecLabel }),
          ...(sharedWorkspaces.length > 0
            ? [t('devices.share.badge', { count: sharedWorkspaces.length })]
            : []),
        ].join(' · ');
    // Which clients hold the connection, and when it opened: the answer to "why is it online".
    const statusTooltip = [activityText, deviceClientKinds(device).join(' · ')]
      .filter(Boolean)
      .join('\n');

    const governancePhase = isGovernanceOnly
      ? (adminGovernance?.phase ?? device.managedPhase)
      : null;
    const governanceDotColor =
      governancePhase === 'running'
        ? cssVar.colorSuccess
        : governancePhase === 'failed'
          ? cssVar.colorError
          : governancePhase === 'waking' || governancePhase === 'pending'
            ? cssVar.colorWarning
            : governancePhase === 'suspended' || governancePhase === 'suspending'
              ? cssVar.colorInfo
              : cssVar.colorTextQuaternary;
    const governanceStatusText =
      governancePhase === 'running'
        ? t('devices.managed.status.running')
        : governancePhase === 'suspended'
          ? t('devices.managed.status.sleeping')
          : governancePhase === 'waking' || governancePhase === 'pending'
            ? t('devices.managed.status.starting')
            : governancePhase === 'suspending'
              ? t('devices.managed.status.stopping')
              : governancePhase === 'deleting'
                ? t('devices.managed.status.deleting')
                : governancePhase === 'failed'
                  ? t('devices.managed.status.failed')
                  : t('devices.managed.status.sleeping');

    const statusText = isGovernanceOnly
      ? governanceStatusText
      : !isManaged && !managedStatus && online
        ? t('devices.status.online')
        : isManaged && !managedStatus && online
          ? t('devices.managed.status.running')
          : activityText;

    return (
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.row, !onOpen && styles.rowReadOnly).className}
        data-governance-only={isGovernanceOnly ? 'true' : undefined}
        gap={12}
        ref={rowRef}
        role={onOpen ? 'link' : undefined}
        tabIndex={onOpen ? 0 : undefined}
        onClick={onOpen}
        onKeyDown={
          onOpen
            ? (e) => {
                // Native link keyboard semantics; keys inside the menu stay with the menu.
                if (e.key === 'Enter' && e.target === e.currentTarget) {
                  e.preventDefault();
                  onOpen();
                }
              }
            : undefined
        }
      >
        <span {...stylex.props(styles.icon, !online && !isManaged && styles.iconOffline)}>
          {isManaged ? (
            <Icon icon={CloudIcon} size={ICON_SIZE.lg} />
          ) : (
            getDeviceIcon(device.platform, ICON_SIZE.lg)
          )}
        </span>

        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
            <Text ellipsis type={online || isManaged ? undefined : 'secondary'} weight={500}>
              {displayName}
            </Text>
            <DeviceRowTags
              adminGovernance={adminGovernance}
              device={device}
              enrollerName={enrollerName}
              isCurrent={isCurrent}
            />
          </Flexbox>
          {metaText && (
            <Text ellipsis fontSize={12} title={metaText} type={'secondary'}>
              {metaText}
            </Text>
          )}
        </Flexbox>

        <Flexbox className={stylex.props(styles.status).className} gap={2}>
          <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
            <span
              aria-hidden
              className={stylex.props(styles.presence).className}
              style={{
                background: isGovernanceOnly
                  ? governanceDotColor
                  : presenceDotColor(managedStatus, online),
              }}
            />
            <Tooltip
              title={
                online && !isManaged ? (
                  <span style={{ whiteSpace: 'pre-line' }}>{statusTooltip}</span>
                ) : (
                  // A long phase line (a sleeping cloud machine) can run past the column.
                  statusText
                )
              }
            >
              <Text
                ellipsis
                fontSize={13}
                style={{ minWidth: 0 }}
                type={
                  (isGovernanceOnly ? governancePhase : managedStatus) === 'failed'
                    ? 'danger'
                    : 'secondary'
                }
              >
                {statusText}
              </Text>
            </Tooltip>
          </Flexbox>
          {freshUsage && <DeviceLoadText diskPercent={freshDiskPercent} usage={freshUsage} />}
          {adminGovernance?.cycleUsageLabel && (
            <Tooltip title={adminGovernance.cycleUsageTooltip}>
              <Text fontSize={12} style={{ color: cssVar.colorTextTertiary }}>
                {adminGovernance.cycleUsageLabel}
              </Text>
            </Tooltip>
          )}
        </Flexbox>

        <Flexbox
          horizontal
          align={'center'}
          gap={8}
          justify={'flex-end'}
          style={{ flex: 'none', minWidth: 32 }}
          onClick={(e) => e.stopPropagation()}
        >
          {device.scope === 'workspace' && device.enroller && (
            <Tooltip title={t('workspaceSetting.devices.enrolledBy', { name: enrollerName })}>
              <UserAvatar avatar={device.enroller.avatar} name={enrollerName} size={20} />
            </Tooltip>
          )}
          {remoteView.visible && !isGovernanceOnly && (
            <Button
              icon={<Icon icon={ScreenShareIcon} />}
              size={'small'}
              onClick={() => void remoteView.open()}
            >
              {tDevice('streaming.remoteView')}
            </Button>
          )}
          {menuItems.length > 0 && (
            <DropdownMenu items={menuItems} placement={'bottomRight'}>
              <ActionIcon icon={MoreHorizontalIcon} size={'small'} title={tCommon('more')} />
            </DropdownMenu>
          )}
        </Flexbox>
      </Flexbox>
    );
  },
);

DeviceRow.displayName = 'DeviceRow';

export default DeviceRow;
