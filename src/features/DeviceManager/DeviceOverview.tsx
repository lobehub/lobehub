'use client';

import { isDesktop } from '@lobechat/const';
import type { DeviceListItem, DeviceWorkspaceShare } from '@lobechat/types';
import { ActionIcon, confirmModal, Flexbox, Icon, Switch, Tag, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import {
  ActivityIcon,
  BotIcon,
  CableIcon,
  CalendarClockIcon,
  CpuIcon,
  FolderIcon,
  GaugeIcon,
  HardDriveIcon,
  HeartPulseIcon,
  KeyRoundIcon,
  LayersIcon,
  type LucideIcon,
  MemoryStickIcon,
  MonitorIcon,
  PlayIcon,
  PowerIcon,
  ScreenShareIcon,
  ServerCogIcon,
  ServerIcon,
  Share2Icon,
  UserIcon,
  XIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import SkeletonBar from '@/components/Skeleton/Bar';
import UserAvatar from '@/components/UserAvatar';
import HostPermissionsButton from '@/features/DeviceStreaming/HostPermissionsButton';
import UnattendedAccess from '@/features/DeviceStreaming/Pairing/UnattendedAccess';
import RemoteControlRow from '@/features/DeviceStreaming/RemoteControl/RemoteControlRow';
import { useRemoteControlStatus } from '@/features/DeviceStreaming/RemoteControl/useRemoteControlStatus';
import { useGatewayKeepAwake } from '@/features/Electron/connection/useGatewayKeepAwake';
import { createWorkspaceLambdaClient } from '@/libs/trpc/client';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';
import { formatSize } from '@/utils/format';
import { isMacOS } from '@/utils/platform';

import Connections from './Connections';
import { refreshDeviceList, refreshOwnDeviceQuota } from './const';
import { BoundAgentList, RunningTopicList } from './DeviceActivity';
import DeviceHealth, { HealthLegend } from './DeviceHealth';
import {
  formatPercent,
  LOAD_THRESHOLDS,
  usageLevel,
  type UsageThresholds,
} from './DeviceHealth/format';
import { usageTextColor, useDeviceMetricSeries } from './DeviceHealth/shared';
import { UsageBar } from './DeviceHealth/UsageMeter';
import { latestUsageView } from './DeviceHealth/viewState';
import { ExecGrantList, GrantExecButton, showsExecGrants } from './ExecGrants';
import { getDeviceIcon, getPlatformLabel } from './getDeviceIcon';
import {
  getManagedDeviceStatus,
  managedStatusBackground,
  managedStatusColor,
  managedStatusLabelKey,
  presenceDotColor,
} from './managedDeviceStatus';
import { overviewRowMarker } from './markers.stylex';

const CARD_PADDING = densityTokens['--lobe-density-card-padding'];
const SECTION_GAP = densityTokens['--lobe-density-section-gap'];

const styles = stylex.create({
  card: {
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    minWidth: '0',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  cardBody: {
    padding: CARD_PADDING,
  },
  cardHeader: {
    paddingBlock: '10px',
    paddingInline: CARD_PADDING,
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  code: {
    overflow: 'hidden',
    minWidth: '0',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '13px',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // Two info cards side by side, stacking once the column gets narrow. The
  // `min(100%, …)` floor lets a lone column shrink below it on a phone instead
  // of overflowing the padded settings container.
  infoGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
    gap: SECTION_GAP,
  },
  // Rows follow the card header contiguously (`UnattendedViewers` included), so
  // "after another row" is "after a marked sibling".
  row: {
    minHeight: '48px',
    paddingBlock: '10px',
    paddingInline: CARD_PADDING,
    borderBlockStartWidth: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', overviewRowMarker)]: '1px',
    },
    borderBlockStartStyle: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', overviewRowMarker)]: 'solid',
    },
    borderBlockStartColor: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', overviewRowMarker)]: cssVar.colorBorderSecondary,
    },
  },
  statGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
    gap: SECTION_GAP,
  },
  statusPill: {
    display: 'inline-flex',
    gap: '6px',
    alignItems: 'center',
    paddingBlock: '2px',
    paddingInline: '10px',
    borderRadius: '999px',
    fontSize: '13px',
    fontWeight: 500,
  },
});

interface DetailCardProps {
  children: ReactNode;
  extra?: ReactNode;
  icon: LucideIcon;
  /** Rows draw their own padding; free-form content gets the card's. */
  padded?: boolean;
  title: string;
}

const DetailCard = ({ children, extra, icon, padded = true, title }: DetailCardProps) => (
  <section {...stylex.props(styles.card)}>
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(styles.cardHeader).className}
      distribution={'space-between'}
      gap={8}
    >
      <Flexbox horizontal align={'center'} gap={8} style={{ fontSize: 13 }}>
        <Icon icon={icon} style={{ color: cssVar.colorTextTertiary }} />
        <Text fontSize={13} weight={500}>
          {title}
        </Text>
      </Flexbox>
      {extra}
    </Flexbox>
    {padded ? <div {...stylex.props(styles.cardBody)}>{children}</div> : children}
  </section>
);

const InfoRow = ({
  children,
  icon,
  label,
}: {
  children: ReactNode;
  icon: LucideIcon;
  label: string;
}) => (
  <Flexbox
    horizontal
    align={'center'}
    className={stylex.props(overviewRowMarker, styles.row).className}
    distribution={'space-between'}
    gap={16}
  >
    <Flexbox horizontal align={'center'} gap={8} style={{ flex: 'none', fontSize: 13 }}>
      <Icon icon={icon} style={{ color: cssVar.colorTextTertiary }} />
      <Text fontSize={13} type={'secondary'}>
        {label}
      </Text>
    </Flexbox>
    <Flexbox
      horizontal
      align={'center'}
      gap={8}
      justify={'flex-end'}
      style={{ minWidth: 0, textAlign: 'end' }}
    >
      {children}
    </Flexbox>
  </Flexbox>
);

const Empty = () => <Text type={'secondary'}>—</Text>;

interface StatCardProps {
  detail?: string;
  icon: LucideIcon;
  /** First read still in flight: placeholders in the reading's own line boxes. */
  loading?: boolean;
  thresholds?: UsageThresholds;
  title: string;
  value: number | null | undefined;
}

/** One reading at a glance: the big share, its absolute size, and the segmented bar. */
const StatCard = ({ detail, icon, loading, thresholds, title, value }: StatCardProps) => (
  <DetailCard icon={icon} title={title}>
    {loading ? (
      <Flexbox aria-busy gap={14}>
        <Flexbox justify={'center'} style={{ height: 34 }}>
          <SkeletonBar height={24} width={72} />
        </Flexbox>
        <SkeletonBar height={8} />
      </Flexbox>
    ) : (
      <Flexbox gap={14}>
        <Flexbox horizontal align={'baseline'} distribution={'space-between'} gap={8}>
          <Text
            fontSize={28}
            style={{ color: usageTextColor(usageLevel(value, thresholds)), lineHeight: 1.2 }}
            weight={600}
          >
            {formatPercent(value)}
          </Text>
          {detail && (
            <Text ellipsis fontSize={13} type={'secondary'}>
              {detail}
            </Text>
          )}
        </Flexbox>
        <UsageBar height={8} thresholds={thresholds} value={value} />
      </Flexbox>
    )}
  </DetailCard>
);

interface DeviceOverviewProps {
  /** Editing the registration: the enroller, workspace owners, admins on a public device. */
  canEdit?: boolean;
  /** Operating the device (client updates); public workspace devices allow any non-viewer member. */
  canOperate: boolean;
  device: DeviceListItem;
  /** True when viewing this desktop app's own local computer. */
  isCurrent?: boolean;
}

const KeepAwakeCard = () => {
  const { t } = useTranslation('setting');
  const { enabled, isLoading, setKeepAwake } = useGatewayKeepAwake();
  // Windows remote control sits behind the Remote view lab, like viewing other devices; once
  // installed it stays here, so it can be turned off with the lab off too.
  const remoteView = useUserStore(labPreferSelectors.enableDeviceStreaming);
  // Remote view is a LobeHub Cloud feature: a self-hosted server shows no remote control here.
  const cloud = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);

  return (
    <DetailCard icon={MonitorIcon} title={t('devices.thisComputer')}>
      <Flexbox gap={20}>
        <Flexbox horizontal align={'center'} gap={16} justify={'space-between'}>
          <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
            <Text weight={500}>{t('devices.keepAwake.title')}</Text>
            <Text fontSize={12} type={'secondary'}>
              {t('devices.keepAwake.desc')}
            </Text>
          </Flexbox>
          <Switch
            checked={!!enabled}
            disabled={isLoading}
            onChange={(checked) => void setKeepAwake(checked)}
          />
        </Flexbox>
        {cloud && <RemoteControlRow labEnabled={remoteView} />}
      </Flexbox>
    </DetailCard>
  );
};

/** This PC's unattended access, while Windows remote control is on. */
const WindowsUnattendedViewersCard = ({ rowClassName }: { rowClassName?: string }) => {
  const { t } = useTranslation('device');
  const { data } = useRemoteControlStatus();
  if (!data?.supported || data.state !== 'running') return null;
  return (
    <DetailCard icon={ScreenShareIcon} padded={false} title={t('streaming.access.title')}>
      <UnattendedAccess rowClassName={rowClassName} />
    </DetailCard>
  );
};

/**
 * Overview tab of the device detail page: runtime + spec cards, the current
 * CPU / memory / load readings, the health history, and the live connections.
 */
const DeviceOverview = ({
  canEdit = false,
  canOperate,
  device,
  isCurrent,
}: DeviceOverviewProps) => {
  const { t } = useTranslation('setting');
  const { t: tDevice } = useTranslation('device');
  const cloud = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const { data, error } = useDeviceMetricSeries(device.deviceId, device.scope);
  const usage = latestUsageView({ data, error });
  const latest = usage.loading ? null : usage.latest;

  const channels = device.channels ?? [];
  const online = channels.length > 0;
  // The persisted copy carries no channels: presence is unknown, not offline.
  const presenceUnknown = !!device.onlineUnknown;
  const managedStatus = getManagedDeviceStatus(device);

  const newest = data?.points.at(-1);
  const cores = data?.cpuCount ?? null;
  const memoryTotal = data?.memoryTotalBytes ?? null;
  const memoryUsed = newest?.memoryUsedBytes ?? null;
  const diskTotal = data?.diskTotalBytes ?? null;
  const diskUsed = newest?.diskUsedBytes ?? null;

  const lastConnected = dayjs(channels[0]?.connectedAt ?? device.lastSeen).fromNow();
  const platformLabel = getPlatformLabel(device.platform, undefined, device.metadata);
  const enrollerName =
    device.enroller?.fullName ||
    device.enroller?.username ||
    t('workspaceSetting.devices.unknownEnroller');

  // Revoke one workspace share of a personal device. The share entry's
  // `deviceId` is the workspace-scoped twin, removed via the workspace-scoped
  // mutation under an explicitly pinned workspace client — the personal
  // settings page has no active workspace context to inherit.
  const handleRevokeShare = (share: DeviceWorkspaceShare) =>
    confirmModal({
      content: t('devices.share.revokeConfirmDesc'),
      okButtonProps: { danger: true },
      okText: t('devices.share.revoke'),
      onOk: async () => {
        try {
          await createWorkspaceLambdaClient(share.workspaceId).device.removeWorkspaceDevice.mutate({
            deviceId: share.deviceId,
          });
          refreshDeviceList();
          void refreshOwnDeviceQuota();
        } catch (error) {
          toast.error((error as Error).message);
          throw error;
        }
      },
      title: t('devices.share.revokeConfirmTitle', {
        name: share.workspaceName ?? share.workspaceId,
      }),
    });

  return (
    <Flexbox gap={16}>
      <div {...stylex.props(styles.infoGrid)}>
        <DetailCard icon={ActivityIcon} padded={false} title={t('devices.detail.runtime')}>
          <InfoRow icon={PowerIcon} label={t('devices.detail.status')}>
            <span
              {...sx(styles.statusPill, {
                background: managedStatus
                  ? managedStatusBackground[managedStatus]
                  : online
                    ? cssVar.colorSuccessBg
                    : cssVar.colorFillTertiary,
                color: managedStatus
                  ? managedStatusColor[managedStatus]
                  : online
                    ? cssVar.colorSuccess
                    : cssVar.colorTextSecondary,
              })}
            >
              <span
                style={{
                  background: presenceDotColor(managedStatus, online),
                  borderRadius: '50%',
                  height: 6,
                  width: 6,
                }}
              />
              {managedStatus
                ? t(managedStatusLabelKey[managedStatus])
                : presenceUnknown
                  ? t('devices.status.checking')
                  : online
                    ? t('devices.status.online')
                    : t('devices.status.offline')}
            </span>
          </InfoRow>
          <InfoRow icon={MonitorIcon} label={t('devices.detail.os')}>
            {platformLabel ? (
              <>
                <span style={{ color: cssVar.colorTextSecondary, display: 'flex' }}>
                  {getDeviceIcon(device.platform, '1em')}
                </span>
                <Text>{platformLabel}</Text>
              </>
            ) : (
              <Empty />
            )}
          </InfoRow>
          <InfoRow icon={CableIcon} label={t('devices.detail.connections')}>
            {online ? <Text>{channels.length}</Text> : <Empty />}
          </InfoRow>
          <InfoRow icon={CalendarClockIcon} label={t('devices.detail.lastConnected')}>
            <Text>{lastConnected}</Text>
          </InfoRow>
          {device.scope === 'workspace' && device.enroller && (
            <InfoRow icon={UserIcon} label={t('workspaceSetting.devices.enrolledByLabel')}>
              <UserAvatar avatar={device.enroller.avatar} name={enrollerName} size={20} />
              <Text ellipsis>{enrollerName}</Text>
            </InfoRow>
          )}
        </DetailCard>

        <DetailCard icon={ServerCogIcon} padded={false} title={t('devices.detail.specs')}>
          <InfoRow icon={ServerIcon} label={t('devices.card.hostname')}>
            {device.hostname ? (
              <span title={device.hostname} {...stylex.props(styles.code)}>
                {device.hostname}
              </span>
            ) : (
              <Empty />
            )}
          </InfoRow>
          <InfoRow icon={LayersIcon} label={t('devices.detail.architecture')}>
            {device.architecture ? <Text>{device.architecture}</Text> : <Empty />}
          </InfoRow>
          <InfoRow icon={CpuIcon} label={t('devices.detail.cpu')}>
            {cores ? <Text>{t('devices.detail.cores', { count: cores })}</Text> : <Empty />}
          </InfoRow>
          <InfoRow icon={MemoryStickIcon} label={t('devices.detail.memory')}>
            {memoryTotal ? <Text>{formatSize(memoryTotal)}</Text> : <Empty />}
          </InfoRow>
          {diskTotal ? (
            <InfoRow icon={HardDriveIcon} label={t('devices.detail.disk')}>
              <Text>{formatSize(diskTotal)}</Text>
            </InfoRow>
          ) : null}
          <InfoRow icon={FolderIcon} label={t('devices.card.workingDir')}>
            {device.defaultCwd ? (
              <span title={device.defaultCwd} {...stylex.props(styles.code)}>
                {device.defaultCwd}
              </span>
            ) : (
              <Empty />
            )}
          </InfoRow>
        </DetailCard>
      </div>

      {/* What the machine is doing for agents — the first thing to check
          before restarting, updating or unsharing it. */}
      <div {...stylex.props(styles.infoGrid)}>
        <DetailCard
          icon={PlayIcon}
          padded={false}
          title={t('devices.activity.runningTopics.title')}
        >
          <RunningTopicList deviceId={device.deviceId} />
        </DetailCard>
        <DetailCard icon={BotIcon} padded={false} title={t('devices.activity.boundAgents.title')}>
          <BoundAgentList canOperate={canOperate} device={device} deviceId={device.deviceId} />
        </DetailCard>
      </div>

      <div {...stylex.props(styles.statGrid)}>
        <StatCard
          detail={cores ? t('devices.detail.cores', { count: cores }) : undefined}
          icon={CpuIcon}
          loading={usage.loading}
          title={t('devices.card.cpuUsage')}
          value={latest?.cpuPercent}
        />
        <StatCard
          icon={MemoryStickIcon}
          loading={usage.loading}
          title={t('devices.card.memoryUsage')}
          value={latest?.memoryPercent}
          detail={
            memoryUsed !== null && memoryTotal
              ? `${formatSize(memoryUsed)} / ${formatSize(memoryTotal)}`
              : undefined
          }
        />
        <StatCard
          icon={GaugeIcon}
          loading={usage.loading}
          thresholds={LOAD_THRESHOLDS}
          title={t('devices.detail.loadUsage')}
          value={latest?.loadPercent}
          detail={
            newest?.load1 !== null && newest?.load1 !== undefined && cores
              ? `${newest.load1.toFixed(2)} / ${t('devices.detail.cores', { count: cores })}`
              : undefined
          }
        />
        {!usage.loading && usage.reportsDisk && (
          <StatCard
            icon={HardDriveIcon}
            title={t('devices.card.diskUsage')}
            value={latest?.diskPercent}
            detail={
              diskUsed !== null && diskTotal
                ? `${formatSize(diskUsed)} / ${formatSize(diskTotal)}`
                : undefined
            }
          />
        )}
      </div>

      <DetailCard extra={<HealthLegend />} icon={HeartPulseIcon} title={t('devices.health.title')}>
        <DeviceHealth deviceId={device.deviceId} scope={device.scope} />
      </DetailCard>

      <DetailCard icon={CableIcon} title={t('devices.detail.connections')}>
        <Connections canEdit={canOperate} device={device} />
      </DetailCard>

      {showsExecGrants(device, canEdit) && (
        <DetailCard
          extra={<GrantExecButton device={device} />}
          icon={KeyRoundIcon}
          padded={false}
          title={t('devices.execGrants.title')}
        >
          <ExecGrantList deviceId={device.deviceId} />
        </DetailCard>
      )}

      {isDesktop && isCurrent && <KeepAwakeCard />}

      {/* This Mac's unattended access: paired devices view it without asking; Cloud only. */}
      {cloud && isDesktop && isCurrent && isMacOS() && (
        <DetailCard
          extra={<HostPermissionsButton />}
          icon={ScreenShareIcon}
          padded={false}
          title={tDevice('streaming.access.title')}
        >
          <UnattendedAccess rowClassName={stylex.props(overviewRowMarker, styles.row).className} />
        </DetailCard>
      )}
      {cloud && isDesktop && isCurrent && !isMacOS() && (
        <WindowsUnattendedViewersCard
          rowClassName={stylex.props(overviewRowMarker, styles.row).className}
        />
      )}

      {device.scope === 'personal' && !!device.sharedWorkspaces?.length && (
        <DetailCard icon={Share2Icon} padded={false} title={t('devices.share.detailLabel')}>
          {device.sharedWorkspaces.map((share) => (
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(overviewRowMarker, styles.row).className}
              gap={8}
              key={share.workspaceId}
            >
              <Text ellipsis style={{ flex: 1, minWidth: 0 }}>
                {share.workspaceName ?? share.workspaceId}
              </Text>
              <Tag size={'small'}>
                {share.visibility === 'private'
                  ? t('devices.share.visibilityTag.private')
                  : t('devices.share.visibilityTag.public')}
              </Tag>
              <ActionIcon
                icon={XIcon}
                size={'small'}
                title={t('devices.share.revoke')}
                onClick={() => handleRevokeShare(share)}
              />
            </Flexbox>
          ))}
        </DetailCard>
      )}
    </Flexbox>
  );
};

export default DeviceOverview;
