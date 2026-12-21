'use client';

import { isDesktop } from '@lobechat/const';
import { HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import {
  agentDisplayName,
  type DeviceExecutionTarget,
  type DeviceListItem,
  isManagedCloudDevice,
  isWakeableManagedDevice,
} from '@lobechat/types';
import { Alert, Button, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  BoxIcon,
  CheckIcon,
  ClockIcon,
  CloudIcon,
  HardDriveIcon,
  LaptopIcon,
  LockIcon,
  MonitorSmartphoneIcon,
  SettingsIcon,
  ZapIcon,
} from 'lucide-react';
import { type ReactElement, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import ManagedDeviceCreateEntry from '@/business/client/features/ManagedDeviceCreateEntry';
import { useManagedDeviceFeatured } from '@/business/client/hooks/useManagedDeviceFeatured';
import AsyncError from '@/components/AsyncError';
import { ICON_SIZE } from '@/const/iconSize';
import { useSelectExecutionTarget } from '@/features/ChatInput/hooks/useSelectExecutionTarget';
import { resolveAgentManagedDeviceVisibility } from '@/features/DeviceManager/BindAgent';
import {
  isCurrentMachineDevice,
  splitPickerDevices,
  useCurrentMachine,
} from '@/features/DeviceManager/devicePicker';
import { OfflineDevicesToggle } from '@/features/DeviceManager/OfflineDevicesToggle';
import { PrivateDeviceBlockPopover } from '@/features/DeviceManager/PrivateDeviceBlock';
import {
  devicePoolForAgent,
  ExecutionTargetDeviceStatus,
  ExecutionTargetIcon,
} from '@/features/ExecutionTargetPicker';
import { getPrivateDeviceBlock } from '@/features/HeterogeneousAgent/ExecutionEnvironment/heteroTargetSelection';
import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { isHeterogeneousSandboxExecutionAvailable } from '@/helpers/executionTarget';
import { useAgentStore } from '@/store/agent';
import { useDeviceList } from '@/store/device';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { densityTokens } from '@/styles/density.stylex';

import { AgentDefaultWorkingDirectoryCard } from './AgentDefaultWorkingDirectoryCard';
import CloudMachineSummaryCard from './CloudMachineSummaryCard';
import type { ExecutionScope } from './executionScope';

type EnvironmentMode = 'auto' | 'cloud' | 'device' | 'none' | 'sandbox';

const styles = stylex.create({
  card: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  deviceRow: {
    alignItems: 'center',
    backgroundColor: {
      ':hover': cssVar.colorFillTertiary,
      'default': 'transparent',
    },
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    cursor: 'pointer',
    display: 'flex',
    gap: 12,
    paddingBlock: 10,
    paddingInline: 12,
    textAlign: 'start',
    width: '100%',
  },
  deviceRowActive: {
    backgroundColor: {
      ':hover': cssVar.colorFillTertiary,
      'default': cssVar.colorFillQuaternary,
    },
    borderColor: cssVar.colorPrimary,
  },
  deviceRowLocked: {
    borderStyle: 'dashed',
    color: cssVar.colorTextTertiary,
  },
  deviceRowDisabled: {
    backgroundColor: {
      ':hover': 'transparent',
      'default': 'transparent',
    },
    cursor: 'not-allowed',
    opacity: 0.55,
  },
  emptyHero: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorInfoBorder,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    paddingBlock: 24,
    paddingInline: 24,
  },
  emptyIconTile: {
    alignItems: 'center',
    backgroundColor: cssVar.colorInfoBg,
    borderRadius: 12,
    color: cssVar.colorInfo,
    display: 'flex',
    flexShrink: 0,
    height: 44,
    justifyContent: 'center',
    width: 44,
  },
  modeCard: {
    alignItems: 'flex-start',
    backgroundColor: {
      ':hover': cssVar.colorFillQuaternary,
      'default': cssVar.colorBgContainer,
    },
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    minWidth: 0,
    paddingBlock: 12,
    paddingInline: 14,
    textAlign: 'start',
    width: '100%',
  },
  modeCardActive: {
    backgroundColor: {
      ':hover': cssVar.colorFillTertiary,
      'default': cssVar.colorFillQuaternary,
    },
    borderColor: cssVar.colorPrimary,
  },
  modeCardCloud: {
    backgroundColor: {
      ':hover': cssVar.colorInfoBgHover,
      'default': cssVar.colorBgContainer,
    },
  },
  modeCardCloudActive: {
    backgroundColor: {
      ':hover': cssVar.colorInfoBgHover,
      'default': cssVar.colorInfoBg,
    },
    borderColor: cssVar.colorInfo,
  },
  modeCardDisabled: {
    backgroundColor: {
      ':hover': cssVar.colorBgContainer,
      'default': cssVar.colorBgContainer,
    },
    cursor: 'not-allowed',
    opacity: 0.55,
  },
  modeGrid3: {
    display: 'grid',
    gap: 10,
    gridTemplateColumns: {
      '@container (max-width: 520px)': 'minmax(0, 1fr)',
      'default': 'repeat(3, minmax(0, 1fr))',
    },
  },
  modeGrid4: {
    display: 'grid',
    gap: 10,
    gridTemplateColumns: {
      '@container (max-width: 420px)': 'minmax(0, 1fr)',
      '@container (max-width: 680px)': 'repeat(2, minmax(0, 1fr))',
      'default': 'repeat(4, minmax(0, 1fr))',
    },
  },
  modeIcon: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorText,
    display: 'flex',
    flexShrink: 0,
    height: 28,
    justifyContent: 'center',
    width: 28,
  },
  modeIconCloud: {
    backgroundColor: cssVar.colorInfoBg,
    color: cssVar.colorInfo,
  },
  perkChip: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillQuaternary,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'inline-flex',
    fontSize: 12,
    gap: 6,
    paddingBlock: 6,
    paddingInline: 10,
  },
  rowIcon: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: 8,
    color: cssVar.colorTextSecondary,
    display: 'flex',
    flexShrink: 0,
    height: 30,
    justifyContent: 'center',
    width: 30,
  },
  rowIconCloud: {
    backgroundColor: cssVar.colorInfoBg,
    color: cssVar.colorInfo,
  },
});

interface AgentEnvironmentPanelProps {
  agentId: string;
  deviceId?: string;
  executionScope?: ExecutionScope;
  isPending: boolean;
  isSelectable: boolean;
  /** The heterogeneous runtime; absent for a LobeHub agent. */
  providerType?: string;
  target?: DeviceExecutionTarget;
}

const resolveInitialMode = ({
  boundDevice,
  target,
}: {
  boundDevice?: DeviceListItem;
  target?: DeviceExecutionTarget;
}): EnvironmentMode | null => {
  if (!target) return null;
  if (target === 'device' && boundDevice && isManagedCloudDevice(boundDevice)) return 'cloud';
  if (target === 'sandbox') return 'sandbox';
  if (target === 'auto') return 'auto';
  // Only a heterogeneous device-only provider still resolves `none`: its
  // pending selection, where no card is active until the user picks a device.
  if (target === 'none') return 'none';
  return 'device';
};

/**
 * Full-page visual execution-environment selector for an Agent:
 * lays out Auto-select (LobeHub agents only), Cloud Machine, Cloud Sandbox, and My Devices as scannable
 * decision cards, followed by the contextual configuration / summary panel for
 * the selected mode.
 */
const AgentEnvironmentPanel = ({
  agentId,
  deviceId,
  isPending,
  isSelectable,
  executionScope,
  providerType,
  target,
}: AgentEnvironmentPanelProps) => {
  const { t } = useTranslation(['setting', 'chat', 'device']);
  const navigate = useWorkspaceAwareNavigate();
  const currentMachine = useCurrentMachine();
  const [showOffline, setShowOffline] = useState(false);

  const agent = useAgentStore((s) => s.agentMap[agentId]);
  const isWorkspaceAgent = !!agent?.workspaceId;
  const scope = isWorkspaceAgent ? 'workspace' : 'personal';
  const { canManageAgent } = useAgentManagementAccess(agentId);
  const selectExecutionTarget = useSelectExecutionTarget(agentId, { scope: executionScope });
  const offersThisComputer = isDesktop && executionScope !== 'workspace';
  const agentDefaultDeviceName = agent ? agentDisplayName(agent, '') || undefined : undefined;
  const createVisibility = resolveAgentManagedDeviceVisibility({
    agentVisibility: agent?.visibility,
    canManageAgent,
    isWorkspaceAgent,
    scope: executionScope,
  });
  const supportsSandbox = isHeterogeneousSandboxExecutionAvailable(providerType);
  const builtin = !providerType;
  const showManagedDeviceCreate = useServerConfigStore(
    serverConfigSelectors.enableManagedCloudDevice,
  );
  const canCreateAndBindCloudDevice = showManagedDeviceCreate && isSelectable;
  const managedDeviceFeatured = useManagedDeviceFeatured(scope);

  const { data: devices, error, isConfirmed, mutate } = useDeviceList();
  const pool = devicePoolForAgent(devices, isWorkspaceAgent);
  const cloudDevices = pool.filter(isManagedCloudDevice);
  const connectedDevices = pool.filter((d) => !isManagedCloudDevice(d));
  const boundDevice = target === 'device' ? pool.find((d) => d.deviceId === deviceId) : undefined;

  const derivedMode = resolveInitialMode({ boundDevice, target });
  const targetKey = `${target}:${deviceId ?? ''}`;
  const [previewState, setPreviewState] = useState<{ key: string; mode: EnvironmentMode } | null>(
    null,
  );
  const setPreviewMode = (mode: EnvironmentMode | null) =>
    setPreviewState(mode ? { key: targetKey, mode } : null);
  const activeMode = previewState?.key === targetKey ? previewState.mode : derivedMode;

  const privateDeviceBlock =
    executionScope === 'self'
      ? undefined
      : getPrivateDeviceBlock({
          canManageAgent,
          isWorkspaceAgent,
          selectionPolicy: agent?.agencyConfig?.executionTargetSelectionPolicy,
          visibility: agent?.visibility,
        });
  const privateDeviceBlockedReason = privateDeviceBlock
    ? t(
        privateDeviceBlock === 'fixed'
          ? 'settingAgent.devicePolicy.privateDeviceFixed'
          : 'settingAgent.devicePolicy.privateDevicePublicAgent',
      )
    : undefined;

  const isDeviceBlocked = (device: DeviceListItem) =>
    device.scope === 'workspace' && device.visibility === 'private' && !!privateDeviceBlockedReason;

  const currentUserId = useUserStore(userProfileSelectors.userId);
  const agentName = agent ? agentDisplayName(agent, t('chat:untitledAgent')) : '';
  const renderBlockedDevice = (device: DeviceListItem, trigger: ReactElement) =>
    privateDeviceBlock ? (
      <PrivateDeviceBlockPopover
        agentId={agentId}
        agentName={agentName}
        block={privateDeviceBlock}
        deviceId={device.deviceId}
        deviceName={device.friendlyName || device.hostname || device.deviceId}
        isEnroller={!!currentUserId && device.enroller?.userId === currentUserId}
        key={device.deviceId}
      >
        {trigger}
      </PrivateDeviceBlockPopover>
    ) : (
      trigger
    );

  const pickableCloudDevices = cloudDevices.filter((d) => !isDeviceBlocked(d));
  const selectedCloudDevice =
    boundDevice && isManagedCloudDevice(boundDevice) ? boundDevice : undefined;

  const { available: availableConnected, offline: offlineConnected } = splitPickerDevices(
    connectedDevices,
    currentMachine,
  );
  const visibleConnected = [
    ...availableConnected,
    ...offlineConnected.filter((d) => target === 'device' && d.deviceId === deviceId),
  ];
  const foldedConnected = offlineConnected.filter(
    (d) => !(target === 'device' && d.deviceId === deviceId),
  );

  const handleChooseMode = (mode: EnvironmentMode) => {
    if (isPending || !isSelectable) return;

    if (mode === 'cloud') {
      if (selectedCloudDevice) {
        setPreviewMode(null);
        return;
      }
      const firstReady =
        pickableCloudDevices.find((d) => d.online || isWakeableManagedDevice(d)) ??
        pickableCloudDevices[0];
      if (firstReady && isConfirmed) {
        setPreviewMode(null);
        void selectExecutionTarget('device', firstReady.deviceId);
      } else {
        setPreviewMode('cloud');
      }
      return;
    }

    if (mode === 'auto') {
      setPreviewMode(null);
      void selectExecutionTarget('auto');
      return;
    }

    if (mode === 'sandbox') {
      if (!supportsSandbox) return;
      setPreviewMode(null);
      void selectExecutionTarget('sandbox');
      return;
    }

    // mode === 'device'
    setPreviewMode('device');
    if (target !== 'local' && !(target === 'device' && !selectedCloudDevice)) {
      if (offersThisComputer) {
        setPreviewMode(null);
        void selectExecutionTarget('local');
      } else {
        const firstOnline = availableConnected.find((d) => d.online && !isDeviceBlocked(d));
        if (firstOnline && isConfirmed) {
          setPreviewMode(null);
          void selectExecutionTarget('device', firstOnline.deviceId);
        }
      }
    }
  };

  const modes: {
    badge?: ReactNode;
    desc: string;
    disabled?: boolean;
    icon: ReactNode;
    key: EnvironmentMode;
    title: string;
  }[] = [
    // Auto-select is its own run mode, listed first like in the chat picker, not a row under My Devices.
    ...(builtin
      ? [
          {
            desc: t('chat:heteroAgent.executionTarget.autoDesc'),
            icon: <ExecutionTargetIcon size={ICON_SIZE.md} target={'auto'} />,
            key: 'auto' as const,
            title: t('chat:heteroAgent.executionTarget.auto'),
          },
        ]
      : []),
    {
      badge: (
        <Tag color={'info'} size={'small'} style={{ flex: 'none' }}>
          {t('settingAgent.envPage.modes.cloud.badge')}
        </Tag>
      ),
      desc: t('settingAgent.envPage.modes.cloud.desc'),
      icon: <Icon icon={CloudIcon} size={ICON_SIZE.md} />,
      key: 'cloud',
      title: t('settingAgent.envPage.modes.cloud.title'),
    },
    {
      badge: supportsSandbox ? (
        <Tag color={'green'} size={'small'} style={{ flex: 'none' }}>
          {t('settingAgent.envPage.modes.sandbox.badge')}
        </Tag>
      ) : undefined,
      desc: supportsSandbox
        ? t('settingAgent.envPage.modes.sandbox.desc')
        : t('chat:heteroAgent.executionTarget.sandboxUnsupported', {
            name: providerType
              ? HETEROGENEOUS_TYPE_LABELS[providerType as keyof typeof HETEROGENEOUS_TYPE_LABELS]
              : undefined,
          }),
      disabled: !supportsSandbox,
      icon: <Icon icon={BoxIcon} size={ICON_SIZE.md} />,
      key: 'sandbox',
      title: t('settingAgent.envPage.modes.sandbox.title'),
    },
    {
      desc: t('settingAgent.envPage.modes.device.desc'),
      icon: <Icon icon={isDesktop ? LaptopIcon : MonitorSmartphoneIcon} size={ICON_SIZE.md} />,
      key: 'device',
      title: t('settingAgent.envPage.modes.device.title'),
    },
  ];

  const renderDeviceRow = (device: DeviceListItem) => {
    const isManaged = isManagedCloudDevice(device);
    const wakeable = isWakeableManagedDevice(device);
    const blocked = isDeviceBlocked(device);
    const selected = target === 'device' && deviceId === device.deviceId;
    const disabled = isPending || !isSelectable || !isConfirmed;
    const locked = blocked && !disabled;
    const label = isCurrentMachineDevice(device, currentMachine)
      ? `${device.friendlyName || device.hostname || device.deviceId} · ${t('device:picker.thisDevice')}`
      : device.friendlyName || device.hostname || device.deviceId;

    const row = (
      <button
        aria-checked={selected}
        disabled={disabled}
        key={device.deviceId}
        role={'radio'}
        type={'button'}
        {...stylex.props(
          styles.deviceRow,
          selected && styles.deviceRowActive,
          disabled && styles.deviceRowDisabled,
          locked && styles.deviceRowLocked,
        )}
        onClick={() => {
          if (disabled || locked) return;
          setPreviewMode(null);
          void selectExecutionTarget('device', device.deviceId);
        }}
      >
        <span {...stylex.props(styles.rowIcon, isManaged && styles.rowIconCloud)}>
          <ExecutionTargetIcon
            devicePlatform={device.platform}
            isCloud={isManaged}
            size={ICON_SIZE.sm}
            target={'device'}
          />
        </span>
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Text ellipsis fontSize={14} weight={500}>
            {label}
          </Text>
          <Text fontSize={12} type={'secondary'}>
            {blocked ? (
              <Flexbox horizontal align={'center'} as={'span'} gap={4}>
                <Icon icon={LockIcon} />
                {privateDeviceBlockedReason}
              </Flexbox>
            ) : (
              <ExecutionTargetDeviceStatus
                offlineLabel={t('chat:heteroAgent.executionTarget.offline')}
                online={device.online}
                onlineLabel={t('chat:heteroAgent.executionTarget.online')}
                sleeping={wakeable}
                sleepingLabel={t('chat:heteroAgent.executionTarget.wakesWhenUsed')}
                unknown={device.onlineUnknown}
                unknownLabel={t('chat:heteroAgent.executionTarget.presenceChecking')}
              />
            )}
          </Text>
        </Flexbox>
        {selected && (
          <Icon
            icon={CheckIcon}
            size={ICON_SIZE.md}
            style={{ color: 'var(--lobe-color-primary)' }}
          />
        )}
      </button>
    );

    return locked ? renderBlockedDevice(device, row) : row;
  };

  return (
    <Flexbox gap={16}>
      {!executionScope && !isSelectable && (
        <Alert showIcon title={t('settingAgent.envPage.fixedNotice')} type={'info'} />
      )}

      <Flexbox gap={10}>
        <Text fontSize={14} weight={600}>
          {t('settingAgent.envPage.modeTitle')}
        </Text>
        <div
          aria-label={t('settingAgent.envPage.modeTitle')}
          role={'radiogroup'}
          {...stylex.props(modes.length === 4 ? styles.modeGrid4 : styles.modeGrid3)}
        >
          {modes.map((mode) => {
            const active = activeMode === mode.key;
            const disabled = isPending || !isSelectable || !!mode.disabled;
            const isCloud = mode.key === 'cloud';

            return (
              <button
                aria-checked={active}
                disabled={disabled}
                key={mode.key}
                role={'radio'}
                type={'button'}
                {...stylex.props(
                  styles.modeCard,
                  isCloud && styles.modeCardCloud,
                  active && (isCloud ? styles.modeCardCloudActive : styles.modeCardActive),
                  disabled && styles.modeCardDisabled,
                )}
                onClick={() => handleChooseMode(mode.key)}
              >
                <Flexbox
                  horizontal
                  align={'center'}
                  gap={8}
                  justify={'space-between'}
                  style={{ width: '100%' }}
                >
                  <span {...stylex.props(styles.modeIcon, isCloud && styles.modeIconCloud)}>
                    {mode.icon}
                  </span>
                  {mode.badge}
                </Flexbox>
                <Flexbox gap={4} style={{ minWidth: 0, width: '100%' }}>
                  <Text ellipsis fontSize={14} weight={600}>
                    {mode.title}
                  </Text>
                  <Text fontSize={12} style={{ lineHeight: 1.5 }} type={'secondary'}>
                    {mode.desc}
                  </Text>
                </Flexbox>
              </button>
            );
          })}
        </div>
      </Flexbox>

      {error ? <AsyncError error={error} variant={'inline'} onRetry={() => void mutate()} /> : null}

      {/* ─── Contextual panel for the active mode ─── */}
      {activeMode === 'cloud' && (
        <Flexbox gap={12}>
          {cloudDevices.length > 0 ? (
            selectedCloudDevice ? (
              <>
                <CloudMachineSummaryCard
                  device={selectedCloudDevice}
                  devices={cloudDevices}
                  isDeviceDisabled={() => isPending || !isSelectable || !isConfirmed}
                  isDeviceLocked={isDeviceBlocked}
                  renderLockedDevice={renderBlockedDevice}
                  createAction={
                    canCreateAndBindCloudDevice ? (
                      <ManagedDeviceCreateEntry
                        defaultName={agentDefaultDeviceName}
                        placement={'toolbar'}
                        scope={scope}
                        size={'small'}
                        surface={'agent_env'}
                        visibility={createVisibility}
                        onCreated={(created) => {
                          setPreviewMode(null);
                          void selectExecutionTarget('device', created.deviceId);
                        }}
                      />
                    ) : null
                  }
                  onSelectDevice={(nextDeviceId) => {
                    setPreviewMode(null);
                    void selectExecutionTarget('device', nextDeviceId);
                  }}
                />
                <AgentDefaultWorkingDirectoryCard
                  agentId={agentId}
                  deviceId={selectedCloudDevice.deviceId}
                  executionScope={executionScope}
                  isPending={isPending}
                  isSelectable={isSelectable}
                  target={'device'}
                />
              </>
            ) : (
              <Flexbox gap={12} {...stylex.props(styles.card)}>
                <Flexbox
                  horizontal
                  align={'center'}
                  gap={8}
                  justify={'space-between'}
                  wrap={'wrap'}
                >
                  <Text fontSize={14} weight={600}>
                    {t('settingAgent.envPage.cloud.listTitle')}
                  </Text>
                  <Flexbox horizontal align={'center'} gap={8}>
                    {canCreateAndBindCloudDevice && (
                      <ManagedDeviceCreateEntry
                        defaultName={agentDefaultDeviceName}
                        placement={'toolbar'}
                        scope={scope}
                        size={'small'}
                        surface={'agent_env'}
                        visibility={createVisibility}
                        onCreated={(created) => {
                          setPreviewMode(null);
                          void selectExecutionTarget('device', created.deviceId);
                        }}
                      />
                    )}
                    <Button
                      icon={<Icon icon={SettingsIcon} />}
                      size={'small'}
                      onClick={() => navigate('/settings/devices')}
                    >
                      {t('settingAgent.envPage.cloud.manageAction')}
                    </Button>
                  </Flexbox>
                </Flexbox>
                <Flexbox gap={8} role={'radiogroup'}>
                  {cloudDevices.map((d) => renderDeviceRow(d))}
                </Flexbox>
              </Flexbox>
            )
          ) : canCreateAndBindCloudDevice && managedDeviceFeatured ? (
            <ManagedDeviceCreateEntry
              defaultName={agentDefaultDeviceName}
              placement={'banner'}
              scope={scope}
              surface={'agent_env'}
              visibility={createVisibility}
              onCreated={(created) => {
                setPreviewMode(null);
                void selectExecutionTarget('device', created.deviceId);
              }}
            />
          ) : (
            <Flexbox gap={16} {...stylex.props(styles.emptyHero)}>
              <Flexbox horizontal align={'flex-start'} gap={14}>
                <span {...stylex.props(styles.emptyIconTile)}>
                  <Icon icon={CloudIcon} size={ICON_SIZE.xl} />
                </span>
                <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
                  <Text fontSize={16} weight={600}>
                    {t('settingAgent.envPage.cloud.emptyTitle')}
                  </Text>
                  <Text fontSize={13} type={'secondary'}>
                    {t('settingAgent.envPage.cloud.emptyDesc')}
                  </Text>
                </Flexbox>
              </Flexbox>

              <Flexbox horizontal gap={8} wrap={'wrap'}>
                <span {...stylex.props(styles.perkChip)}>
                  <Icon icon={HardDriveIcon} />
                  <span>{t('settingAgent.envPage.cloud.perkPersist')}</span>
                </span>
                <span {...stylex.props(styles.perkChip)}>
                  <Icon icon={ZapIcon} />
                  <span>{t('settingAgent.envPage.cloud.perkAlwaysOn')}</span>
                </span>
                <span {...stylex.props(styles.perkChip)}>
                  <Icon icon={ClockIcon} />
                  <span>{t('settingAgent.envPage.cloud.perkSleepFree')}</span>
                </span>
              </Flexbox>

              {canCreateAndBindCloudDevice && (
                <ManagedDeviceCreateEntry
                  defaultName={agentDefaultDeviceName}
                  placement={'empty'}
                  scope={scope}
                  surface={'agent_env'}
                  visibility={createVisibility}
                  onCreated={(created) => {
                    setPreviewMode(null);
                    void selectExecutionTarget('device', created.deviceId);
                  }}
                />
              )}
            </Flexbox>
          )}
        </Flexbox>
      )}

      {activeMode === 'device' && (
        <>
          <Flexbox gap={12} {...stylex.props(styles.card)}>
            <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
              <Text fontSize={14} weight={600}>
                {t('settingAgent.envPage.device.listTitle')}
              </Text>
              <Button
                icon={<Icon icon={SettingsIcon} />}
                size={'small'}
                onClick={() => navigate('/settings/devices')}
              >
                {t('settingAgent.envPage.device.manageDevices')}
              </Button>
            </Flexbox>

            <Flexbox gap={8} role={'radiogroup'}>
              {offersThisComputer && (
                <button
                  aria-checked={target === 'local'}
                  disabled={isPending || !isSelectable}
                  role={'radio'}
                  type={'button'}
                  {...stylex.props(
                    styles.deviceRow,
                    target === 'local' && styles.deviceRowActive,
                    (isPending || !isSelectable) && styles.deviceRowDisabled,
                  )}
                  onClick={() => {
                    if (isPending || !isSelectable) return;
                    setPreviewMode(null);
                    void selectExecutionTarget('local');
                  }}
                >
                  <span {...stylex.props(styles.rowIcon)}>
                    <ExecutionTargetIcon size={ICON_SIZE.sm} target={'local'} />
                  </span>
                  <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
                    <Text fontSize={14} weight={500}>
                      {t('chat:heteroAgent.executionTarget.local')}
                    </Text>
                    <Text fontSize={12} type={'secondary'}>
                      {t('chat:heteroAgent.executionTarget.localDesc')}
                    </Text>
                  </Flexbox>
                  {target === 'local' && (
                    <Icon
                      icon={CheckIcon}
                      size={ICON_SIZE.md}
                      style={{ color: 'var(--lobe-color-primary)' }}
                    />
                  )}
                </button>
              )}

              {visibleConnected.map((d) => renderDeviceRow(d))}

              {foldedConnected.length > 0 && (
                <OfflineDevicesToggle
                  count={foldedConnected.length}
                  expanded={showOffline}
                  onToggle={() => setShowOffline((v) => !v)}
                />
              )}
              {showOffline && foldedConnected.map((d) => renderDeviceRow(d))}

              {!isDesktop && visibleConnected.length === 0 && foldedConnected.length === 0 && (
                <Text fontSize={12} type={'secondary'}>
                  {t(
                    isWorkspaceAgent
                      ? 'settingAgent.devicePolicy.noPublicDevice'
                      : 'chat:heteroAgent.executionTarget.noDevices',
                  )}
                </Text>
              )}
            </Flexbox>
          </Flexbox>

          {(target === 'local' ||
            (target === 'device' && !selectedCloudDevice && Boolean(deviceId))) && (
            <AgentDefaultWorkingDirectoryCard
              agentId={agentId}
              deviceId={deviceId}
              executionScope={executionScope}
              isPending={isPending}
              isSelectable={isSelectable}
              target={target}
            />
          )}
        </>
      )}
    </Flexbox>
  );
};

export default AgentEnvironmentPanel;
