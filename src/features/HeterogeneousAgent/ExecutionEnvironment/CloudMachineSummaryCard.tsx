'use client';

import { isDesktop } from '@lobechat/const';
import {
  type DeviceListItem,
  type HeterogeneousProviderConfig,
  isCodingPlanDevice,
  isManagedCloudDevice,
  isWakeableManagedDevice,
} from '@lobechat/types';
import {
  ActionIcon,
  Button,
  Flexbox,
  Icon,
  Popover,
  Snippet,
  Tag,
  Text,
  toast,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import {
  AlertTriangleIcon,
  CloudIcon,
  ExternalLinkIcon,
  FolderIcon,
  PlayIcon,
  RefreshCwIcon,
  SettingsIcon,
  SquareTerminalIcon,
} from 'lucide-react';
import { useState } from 'react';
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
import { getDeviceIcon } from '@/features/DeviceManager/getDeviceIcon';
import {
  getManagedDeviceStatus,
  managedStatusBackground,
  managedStatusColor,
  managedStatusLabelKey,
  presenceDotColor,
} from '@/features/DeviceManager/managedDeviceStatus';
import { getHeterogeneousAgentClientConfig } from '@/features/HeterogeneousAgent/clientConfig';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { deviceService } from '@/services/device';
import { electronSystemService } from '@/services/electron/system';
import { useDeviceList } from '@/store/device';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';
import { formatSize } from '@/utils/format';

import { getDeviceInstallCommands } from './deviceCliStatus';
import DeviceConfigSections from './DeviceConfigSections';
import { useDeviceCliStatus } from './useDeviceCliStatus';

const openExternal = (url: string) => {
  const opened = isDesktop
    ? electronSystemService.openExternalLink(url)
    : Promise.resolve(window.open(url, '_blank', 'noopener,noreferrer'));
  opened.catch(console.error);
};

const styles = stylex.create({
  card: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    overflow: 'hidden',
  },
  cliAlertBanner: {
    backgroundColor: cssVar.colorWarningBg,
    borderBlockStartColor: cssVar.colorWarningBorder,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    paddingBlock: 12,
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  code: {
    color: cssVar.colorText,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  header: {
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  iconTile: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: 10,
    color: cssVar.colorTextSecondary,
    display: 'flex',
    flexShrink: 0,
    height: 40,
    justifyContent: 'center',
    width: 40,
  },
  iconTileCloud: {
    backgroundColor: cssVar.colorInfoBg,
    color: cssVar.colorInfo,
  },
  metaSection: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    paddingBlock: 12,
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  reasonDetails: {
    maxHeight: 200,
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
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
});

interface CloudMachineSummaryCardProps {
  canEdit?: boolean;
  device: DeviceListItem;
  onEnvChange?: (env: Record<string, string>) => Promise<void> | void;
  /** Heterogeneous CLI provider config; present for CLI agents, absent for built-in agents. */
  provider?: HeterogeneousProviderConfig;
}

/**
 * Unified "Current Device" card for the machine currently bound to an Agent:
 * device header (presence, Coding Plan tag, abnormal-only CLI tag, inline specs & sleeping note,
 * wake / terminal / detail actions), abnormal-only CLI recovery strip, optional live metrics,
 * and for CLI agents the Config Directory & Environment Variables rows separated by dividers.
 */
const CloudMachineSummaryCard = ({
  canEdit = false,
  device,
  onEnvChange,
  provider,
}: CloudMachineSummaryCardProps) => {
  const { t } = useTranslation(['setting', 'chat']);
  const navigate = useWorkspaceAwareNavigate();
  const { mutate: refreshDevices } = useDeviceList();
  const { data, error } = useDeviceMetricSeries(device.deviceId, device.scope);
  const [waking, setWaking] = useState(false);

  // Only probe CLI status for heterogeneous CLI agents; when empty deviceId, no scan fires.
  const cliStatus = useDeviceCliStatus({
    agentType: provider?.type ?? '',
    deviceId: provider ? device.deviceId : '',
  });

  const isCloud = isManagedCloudDevice(device);
  const isCodingPlan = isCodingPlanDevice(device);
  const channels = device.channels ?? [];
  const online = channels.length > 0;
  const managedStatus = getManagedDeviceStatus(device);
  const wakeable = isWakeableManagedDevice(device);
  const usage = latestUsageView({ data, error });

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
      : wakeable
        ? t('settingAgent.envPage.cloud.sleepingInline')
        : !managedStatus
          ? t('devices.lastSeen', { time: dayjs(device.lastSeen).fromNow() })
          : null;

  const subtitle = [...specParts, connectionPart].filter(Boolean).join(' · ');

  // Only surface CLI state when abnormal (missing / scan failed / device missing).
  // Healthy CLI versions are intentionally omitted from this page.
  const isCliAbnormal =
    Boolean(provider) &&
    (cliStatus.state.status === 'unavailable' ||
      cliStatus.state.status === 'scanFailed' ||
      cliStatus.state.status === 'deviceMissing');

  const providerConfig = provider ? getHeterogeneousAgentClientConfig(provider.type) : undefined;
  const providerDisplayName = providerConfig?.title || provider?.type || '';
  const install =
    providerConfig && 'install' in providerConfig ? providerConfig.install : undefined;
  const signInCommand =
    providerConfig && 'auth' in providerConfig ? providerConfig.auth.signInCommand : undefined;
  const installCommands =
    cliStatus.state.status === 'unavailable' && install
      ? getDeviceInstallCommands(install.commands, device.platform)
      : [];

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
    <Flexbox gap={8}>
      <Text fontSize={13} type={'secondary'} weight={500}>
        {t('settingAgent.envPage.currentDeviceTitle')}
      </Text>
      <Flexbox {...stylex.props(styles.card)}>
        {/* ─── Device header ─── */}
        <Flexbox
          horizontal
          align={'center'}
          gap={12}
          justify={'space-between'}
          wrap={'wrap'}
          {...stylex.props(styles.header)}
        >
          <Flexbox horizontal align={'center'} flex={1} gap={12} style={{ minWidth: 200 }}>
            <span {...stylex.props(styles.iconTile, isCloud && styles.iconTileCloud)}>
              {isCloud ? (
                <Icon icon={CloudIcon} size={ICON_SIZE.xl} />
              ) : (
                getDeviceIcon(device.platform, ICON_SIZE.xl)
              )}
            </span>
            <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
              <Flexbox horizontal align={'center'} gap={6} wrap={'wrap'}>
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
                {isCodingPlan && (
                  <Tag color={'purple'} size={'small'} style={{ marginInlineEnd: 0 }}>
                    {t('chat:heteroAgent.executionTarget.codingPlanTag')}
                  </Tag>
                )}
                {isCliAbnormal && (
                  <Tag
                    color={cliStatus.state.status === 'scanFailed' ? 'warning' : 'error'}
                    size={'small'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {cliStatus.state.status === 'scanFailed'
                      ? t('heterogeneousStatus.device.scanFailedTag')
                      : t('settingAgent.envPage.cliAbnormalTag')}
                  </Tag>
                )}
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
          </Flexbox>
        </Flexbox>

        {/* ─── Abnormal-only CLI warning banner ─── */}
        {isCliAbnormal && provider && (
          <Flexbox gap={10} {...stylex.props(styles.cliAlertBanner)}>
            <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
              <Flexbox horizontal align={'center'} flex={1} gap={8} style={{ minWidth: 200 }}>
                <Icon
                  icon={AlertTriangleIcon}
                  style={{ color: cssVar.colorWarning, flexShrink: 0 }}
                />
                <Text fontSize={13}>
                  {cliStatus.state.status === 'unavailable'
                    ? t('heterogeneousStatus.device.unavailable', {
                        device: displayName,
                        name: providerDisplayName,
                      })
                    : cliStatus.state.status === 'deviceMissing'
                      ? t('heterogeneousStatus.device.missing')
                      : t('heterogeneousStatus.device.scanFailed', {
                          device: displayName,
                          name: providerDisplayName,
                        })}
                </Text>
                {cliStatus.state.status === 'scanFailed' && cliStatus.state.reason && (
                  <Popover
                    placement={'bottomLeft'}
                    styles={{ content: { maxWidth: 'min(400px, 80vw)' } }}
                    trigger={'click'}
                    content={
                      <Text fontSize={12} {...stylex.props(styles.reasonDetails)}>
                        {cliStatus.state.reason}
                      </Text>
                    }
                  >
                    <Button size={'small'} variant={'ghost'}>
                      {t('heterogeneousStatus.device.showDetails')}
                    </Button>
                  </Popover>
                )}
              </Flexbox>
              <Tooltip title={t('heterogeneousStatus.redetect')}>
                <ActionIcon
                  aria-label={t('heterogeneousStatus.redetect')}
                  disabled={cliStatus.isRedetecting}
                  icon={RefreshCwIcon}
                  loading={cliStatus.isRedetecting}
                  size={'small'}
                  onClick={cliStatus.redetect}
                />
              </Tooltip>
            </Flexbox>

            {installCommands.length > 0 && install && (
              <Flexbox gap={6}>
                {installCommands.map((command) => (
                  <Snippet key={command} language={'bash'}>
                    {command}
                  </Snippet>
                ))}
                <Flexbox
                  horizontal
                  align={'center'}
                  gap={8}
                  justify={'space-between'}
                  wrap={'wrap'}
                >
                  {signInCommand && (
                    <Text fontSize={12} type={'secondary'}>
                      {t('heterogeneousStatus.device.afterInstall', { command: signInCommand })}
                    </Text>
                  )}
                  <Button
                    icon={<Icon icon={ExternalLinkIcon} />}
                    size={'small'}
                    onClick={() => openExternal(install.docsUrl)}
                  >
                    {t('heterogeneousStatus.device.openDocs')}
                  </Button>
                </Flexbox>
              </Flexbox>
            )}
          </Flexbox>
        )}

        {/* ─── Live usage metrics / default working directory ─── */}
        {(online || (!provider && device.defaultCwd)) && (
          <Flexbox gap={10} {...stylex.props(styles.metaSection)}>
            {!provider && device.defaultCwd && (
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

        {/* ─── Config directory & Environment variables (CLI agents) ─── */}
        {provider && (
          <DeviceConfigSections
            canEdit={canEdit}
            isCodingPlan={isCodingPlan}
            isSleeping={wakeable}
            provider={provider}
            onEnvChange={onEnvChange}
          />
        )}
      </Flexbox>
    </Flexbox>
  );
};

export default CloudMachineSummaryCard;
