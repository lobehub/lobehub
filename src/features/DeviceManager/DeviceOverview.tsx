'use client';

import { isDesktop } from '@lobechat/const';
import type { DeviceListItem, DeviceWorkspaceShare } from '@lobechat/types';
import { ActionIcon, confirmModal, Flexbox, Switch, Tag, Text, toast } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import {
  BotIcon,
  CableIcon,
  CpuIcon,
  FolderIcon,
  InfoIcon,
  KeyRoundIcon,
  MonitorIcon,
  ScreenShareIcon,
  ServerIcon,
  Share2Icon,
  TerminalSquareIcon,
  UserIcon,
  XIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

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
import { formatSize } from '@/utils/format';
import { isMacOS } from '@/utils/platform';

import AgentRuntimes from './AgentRuntimes';
import Connections from './Connections';
import { refreshDeviceList, refreshOwnDeviceQuota } from './const';
import { DetailCard, detailStyles, EmptyValue, InfoRow } from './DetailCard';
import { BoundAgentList, RunningTopicList } from './DeviceActivity';
import { useDeviceMetricSeries } from './DeviceHealth/shared';
import { ExecGrantList, GrantExecButton, showsExecGrants } from './ExecGrants';
import { getPlatformLabel } from './getDeviceIcon';
import HealthSummaryCard from './HealthSummaryCard';
import { overviewRowMarker } from './markers.stylex';

const rowClassName = stylex.props(overviewRowMarker, detailStyles.row).className;

interface DeviceOverviewProps {
  /** Editing the registration: the enroller, workspace owners, admins on a public device. */
  canEdit?: boolean;
  /** Operating the device (client updates); public workspace devices allow any non-viewer member. */
  canOperate: boolean;
  device: DeviceListItem;
  /** True when viewing this desktop app's own local computer. */
  isCurrent?: boolean;
  onOpenMonitoring: () => void;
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
 * Overview tab of the device detail page: only what a person acts on. Whether
 * the machine is fine (one sentence; the charts are on Monitoring), what it
 * runs for agents, its apps and their updates, who it is shared with, and
 * what it is.
 */
const DeviceOverview = ({
  canEdit = false,
  canOperate,
  device,
  isCurrent,
  onOpenMonitoring,
}: DeviceOverviewProps) => {
  const { t } = useTranslation('setting');
  const { t: tDevice } = useTranslation('device');
  const cloud = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const { data } = useDeviceMetricSeries(device.deviceId, device.scope);

  const hardware = [
    data?.cpuCount ? t('devices.detail.cores', { count: data.cpuCount }) : null,
    data?.memoryTotalBytes
      ? t('devices.detail.hardwareMemory', { size: formatSize(data.memoryTotalBytes) })
      : null,
    data?.diskTotalBytes
      ? t('devices.detail.hardwareDisk', { size: formatSize(data.diskTotalBytes) })
      : null,
  ].filter(Boolean);
  const system = getPlatformLabel(device.platform, device.architecture, device.metadata);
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
      <HealthSummaryCard device={device} onOpenMonitoring={onOpenMonitoring} />

      {/* What the machine is doing for agents — the first thing to check
          before restarting, updating or unsharing it. */}
      <DetailCard icon={BotIcon} padded={false} title={t('devices.detail.agentsCard')}>
        <RunningTopicList deviceId={device.deviceId} />
        <BoundAgentList canOperate={canOperate} device={device} deviceId={device.deviceId} />
      </DetailCard>

      <DetailCard icon={TerminalSquareIcon} title={t('devices.detail.tabs.agents')}>
        <AgentRuntimes device={device} />
      </DetailCard>

      <DetailCard icon={CableIcon} title={t('devices.detail.apps')}>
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
          <UnattendedAccess rowClassName={rowClassName} />
        </DetailCard>
      )}
      {cloud && isDesktop && isCurrent && !isMacOS() && (
        <WindowsUnattendedViewersCard rowClassName={rowClassName} />
      )}

      {device.scope === 'personal' && !!device.sharedWorkspaces?.length && (
        <DetailCard icon={Share2Icon} padded={false} title={t('devices.share.detailLabel')}>
          {device.sharedWorkspaces.map((share) => (
            <Flexbox
              horizontal
              align={'center'}
              className={rowClassName}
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

      <DetailCard icon={InfoIcon} padded={false} title={t('devices.detail.facts')}>
        <InfoRow icon={MonitorIcon} label={t('devices.detail.system')}>
          {system ? <Text>{system}</Text> : <EmptyValue />}
        </InfoRow>
        {hardware.length > 0 && (
          <InfoRow icon={CpuIcon} label={t('devices.detail.hardware')}>
            <Text>{hardware.join(' · ')}</Text>
          </InfoRow>
        )}
        {device.hostname && device.friendlyName && device.hostname !== device.friendlyName && (
          <InfoRow icon={ServerIcon} label={t('devices.card.hostname')}>
            <span title={device.hostname} {...stylex.props(detailStyles.code)}>
              {device.hostname}
            </span>
          </InfoRow>
        )}
        {device.defaultCwd && (
          <InfoRow icon={FolderIcon} label={t('devices.card.workingDir')}>
            <span title={device.defaultCwd} {...stylex.props(detailStyles.code)}>
              {device.defaultCwd}
            </span>
          </InfoRow>
        )}
        {device.scope === 'workspace' && device.enroller && (
          <InfoRow icon={UserIcon} label={t('workspaceSetting.devices.enrolledByLabel')}>
            <UserAvatar avatar={device.enroller.avatar} name={enrollerName} size={20} />
            <Text ellipsis>{enrollerName}</Text>
          </InfoRow>
        )}
      </DetailCard>
    </Flexbox>
  );
};

export default DeviceOverview;
