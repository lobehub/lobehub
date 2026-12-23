'use client';

import { isDesktop } from '@lobechat/const';
import { HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import {
  agentDisplayName,
  type DeviceExecutionTarget,
  type DeviceListItem,
  type HeterogeneousProviderConfig,
  isCodingPlanDevice,
  isManagedCloudDevice,
  isWakeableManagedDevice,
} from '@lobechat/types';
import {
  Alert,
  Button,
  Flexbox,
  Icon,
  Select,
  type SelectOption,
  type SelectOptions,
  Tag,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  BoxIcon,
  ClockIcon,
  CloudIcon,
  HardDriveIcon,
  LaptopIcon,
  LockIcon,
  MonitorSmartphoneIcon,
  SettingsIcon,
  ZapIcon,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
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
import {
  getManagedDeviceStatus,
  managedStatusLabelKey,
  presenceDotColor,
} from '@/features/DeviceManager/managedDeviceStatus';
import { devicePoolForAgent, ExecutionTargetIcon } from '@/features/ExecutionTargetPicker';
import { getPrivateDeviceBlock } from '@/features/HeterogeneousAgent/ExecutionEnvironment/heteroTargetSelection';
import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { isHeterogeneousSandboxExecutionAvailable } from '@/helpers/executionTarget';
import { useAgentStore } from '@/store/agent';
import { useDeviceList } from '@/store/device';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { sx } from '@/styles/sx';

import { AgentDefaultWorkingDirectoryCard } from './AgentDefaultWorkingDirectoryCard';
import CloudMachineSummaryCard from './CloudMachineSummaryCard';
import type { ExecutionScope } from './executionScope';

type EnvironmentMode = 'auto' | 'cloud' | 'device' | 'none' | 'sandbox';

const DEVICE_VALUE_PREFIX = 'device:';
const toDeviceOptionValue = (id: string) => `${DEVICE_VALUE_PREFIX}${id}`;

const styles = stylex.create({
  countBadge: {
    color: cssVar.colorTextTertiary,
    flexShrink: 0,
    fontSize: 12,
    whiteSpace: 'nowrap',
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
    gap: 6,
    minWidth: 0,
    paddingBlock: 10,
    paddingInline: 12,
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
    height: 24,
    justifyContent: 'center',
    width: 24,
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
  pickerBar: {
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
  },
  pickerSelect: {
    flex: '1',
    minWidth: 220,
  },
  statusDot: {
    borderRadius: '50%',
    flexShrink: 0,
    height: 7,
    width: 7,
  },
});

interface AgentEnvironmentPanelProps {
  agentId: string;
  canEdit?: boolean;
  deviceId?: string;
  executionScope?: ExecutionScope;
  isPending: boolean;
  isSelectable: boolean;
  onEnvChange?: (env: Record<string, string>) => Promise<void> | void;
  /** Heterogeneous CLI provider config; absent for built-in agents. */
  provider?: HeterogeneousProviderConfig;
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
 * Execution-environment selector for an Agent:
 * compact run-mode decision strip (Auto-select first, LobeHub agents only) + single-line device dropdown (with Create / Manage),
 * followed by the unified Current Device card (header, abnormal-only CLI alert,
 * Config Directory, and Environment Variables).
 */
const AgentEnvironmentPanel = ({
  agentId,
  canEdit = false,
  deviceId,
  isPending,
  isSelectable,
  executionScope,
  onEnvChange,
  provider,
  providerType,
  target,
}: AgentEnvironmentPanelProps) => {
  const { t } = useTranslation(['setting', 'chat', 'device']);
  const navigate = useWorkspaceAwareNavigate();
  const currentMachine = useCurrentMachine();

  const resolvedProviderType = provider?.type ?? providerType;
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
  const supportsSandbox = isHeterogeneousSandboxExecutionAvailable(resolvedProviderType);
  const builtin = !resolvedProviderType;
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

  const pickableCloudDevices = cloudDevices.filter((d) => !isDeviceBlocked(d));
  const selectedCloudDevice =
    boundDevice && isManagedCloudDevice(boundDevice) ? boundDevice : undefined;
  const selectedConnectedDevice =
    boundDevice && !isManagedCloudDevice(boundDevice) ? boundDevice : undefined;

  const { available: availableConnected, offline: offlineConnected } = splitPickerDevices(
    connectedDevices,
    currentMachine,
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
            icon: <ExecutionTargetIcon size={ICON_SIZE.sm} target={'auto'} />,
            key: 'auto' as const,
            title: t('chat:heteroAgent.executionTarget.auto'),
          },
        ]
      : []),
    {
      badge: (
        <Tag color={'info'} size={'small'} style={{ flex: 'none', marginInlineEnd: 0 }}>
          {t('settingAgent.envPage.modes.cloud.badge')}
        </Tag>
      ),
      desc: t('settingAgent.envPage.modes.cloud.desc'),
      icon: <Icon icon={CloudIcon} size={ICON_SIZE.sm} />,
      key: 'cloud',
      title: t('settingAgent.envPage.modes.cloud.title'),
    },
    {
      badge: supportsSandbox ? (
        <Tag color={'green'} size={'small'} style={{ flex: 'none', marginInlineEnd: 0 }}>
          {t('settingAgent.envPage.modes.sandbox.badge')}
        </Tag>
      ) : undefined,
      desc: supportsSandbox
        ? t('settingAgent.envPage.modes.sandbox.desc')
        : t('chat:heteroAgent.executionTarget.sandboxUnsupported', {
            name: resolvedProviderType
              ? HETEROGENEOUS_TYPE_LABELS[
                  resolvedProviderType as keyof typeof HETEROGENEOUS_TYPE_LABELS
                ]
              : undefined,
          }),
      disabled: !supportsSandbox,
      icon: <Icon icon={BoxIcon} size={ICON_SIZE.sm} />,
      key: 'sandbox',
      title: t('settingAgent.envPage.modes.sandbox.title'),
    },
    {
      desc: t('settingAgent.envPage.modes.device.desc'),
      icon: <Icon icon={isDesktop ? LaptopIcon : MonitorSmartphoneIcon} size={ICON_SIZE.sm} />,
      key: 'device',
      title: t('settingAgent.envPage.modes.device.title'),
    },
  ];

  const deviceStatusText = (device: DeviceListItem) => {
    const managedStatus = getManagedDeviceStatus(device);
    if (managedStatus) return t(managedStatusLabelKey[managedStatus]);
    if (device.onlineUnknown) return t('chat:heteroAgent.executionTarget.presenceChecking');
    return (device.channels ?? []).length > 0
      ? t('chat:heteroAgent.executionTarget.online')
      : t('chat:heteroAgent.executionTarget.offline');
  };

  const deviceLabelText = (device: DeviceListItem) => {
    const base = device.friendlyName || device.hostname || device.deviceId;
    return isCurrentMachineDevice(device, currentMachine)
      ? `${base} · ${t('device:picker.thisDevice')}`
      : base;
  };

  const renderDeviceSelectRow = (device: DeviceListItem, compact = false, countNote?: string) => {
    const blocked = isDeviceBlocked(device);
    const managedStatus = getManagedDeviceStatus(device);
    const online = (device.channels ?? []).length > 0;
    const label = deviceLabelText(device);

    return (
      <Flexbox
        horizontal
        align={'center'}
        flex={1}
        gap={8}
        justify={'space-between'}
        style={{ minWidth: 0, width: '100%' }}
      >
        <Flexbox horizontal align={'center'} flex={1} gap={8} style={{ minWidth: 0 }}>
          <span
            aria-hidden
            {...sx(styles.statusDot, {
              backgroundColor: presenceDotColor(managedStatus, online),
            })}
          />
          <Text ellipsis fontSize={13} weight={compact ? 500 : 400}>
            {label}
          </Text>
          {isCodingPlanDevice(device) && (
            <Tag color={'purple'} size={'small'} style={{ flex: 'none', marginInlineEnd: 0 }}>
              {t('chat:heteroAgent.executionTarget.codingPlanTag')}
            </Tag>
          )}
          {blocked && <Icon icon={LockIcon} style={{ color: cssVar.colorTextTertiary }} />}
        </Flexbox>
        {compact && countNote ? (
          <span {...stylex.props(styles.countBadge)}>{countNote}</span>
        ) : !compact ? (
          <Text fontSize={12} style={{ flexShrink: 0 }} type={'secondary'}>
            {blocked ? privateDeviceBlockedReason : deviceStatusText(device)}
          </Text>
        ) : null}
      </Flexbox>
    );
  };

  const pickerDisabled = isPending || !isSelectable || !isConfirmed;

  const cloudSelectOptions: SelectOption<string>[] = cloudDevices.map((device) => ({
    disabled: pickerDisabled || isDeviceBlocked(device),
    label: renderDeviceSelectRow(device),
    title: deviceLabelText(device),
    value: toDeviceOptionValue(device.deviceId),
  }));

  const deviceSelectOptions: SelectOptions<string> = [
    ...(offersThisComputer
      ? [
          {
            label: (
              <Flexbox horizontal align={'center'} gap={8}>
                <ExecutionTargetIcon size={ICON_SIZE.sm} target={'local'} />
                <Text fontSize={13}>{t('chat:heteroAgent.executionTarget.local')}</Text>
              </Flexbox>
            ),
            title: t('chat:heteroAgent.executionTarget.local'),
            value: 'local',
          },
        ]
      : []),
    ...availableConnected.map((device) => ({
      disabled: pickerDisabled || isDeviceBlocked(device),
      label: renderDeviceSelectRow(device),
      title: deviceLabelText(device),
      value: toDeviceOptionValue(device.deviceId),
    })),
    ...(offlineConnected.length > 0
      ? [
          {
            label: t('settingAgent.envPage.device.offlineGroup', {
              count: offlineConnected.length,
            }),
            options: offlineConnected.map((device) => ({
              disabled: pickerDisabled || isDeviceBlocked(device),
              label: renderDeviceSelectRow(device),
              title: deviceLabelText(device),
              value: toDeviceOptionValue(device.deviceId),
            })),
          },
        ]
      : []),
  ];

  const selectedDeviceSelectValue =
    target === 'local'
      ? 'local'
      : selectedConnectedDevice
        ? toDeviceOptionValue(selectedConnectedDevice.deviceId)
        : undefined;

  const hasDeviceChoices =
    offersThisComputer || availableConnected.length > 0 || offlineConnected.length > 0;

  return (
    <Flexbox gap={20}>
      {!executionScope && !isSelectable && (
        <Alert showIcon title={t('settingAgent.envPage.fixedNotice')} type={'info'} />
      )}

      {/* ─── Section 1: Running location (compact mode cards + 1-line device dropdown) ─── */}
      <Flexbox gap={10}>
        <Text fontSize={13} type={'secondary'} weight={500}>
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
                <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0, width: '100%' }}>
                  <span {...stylex.props(styles.modeIcon, isCloud && styles.modeIconCloud)}>
                    {mode.icon}
                  </span>
                  <Text ellipsis fontSize={14} style={{ flex: 1, minWidth: 0 }} weight={600}>
                    {mode.title}
                  </Text>
                  {mode.badge}
                </Flexbox>
                <Text fontSize={12} style={{ width: '100%' }} type={'secondary'}>
                  {mode.desc}
                </Text>
              </button>
            );
          })}
        </div>

        {/* Single-line Cloud Machine dropdown */}
        {activeMode === 'cloud' && cloudDevices.length > 0 && (
          <div {...stylex.props(styles.pickerBar)}>
            <Select
              {...stylex.props(styles.pickerSelect)}
              disabled={pickerDisabled}
              optionRender={(option) => option.label}
              options={cloudSelectOptions}
              placeholder={t('settingAgent.envPage.cloud.listTitle')}
              popupMatchSelectWidth={true}
              labelRender={(option) => {
                if (typeof option.value !== 'string') return option.label;
                const id = option.value.startsWith(DEVICE_VALUE_PREFIX)
                  ? option.value.slice(DEVICE_VALUE_PREFIX.length)
                  : option.value;
                const matched = cloudDevices.find((d) => d.deviceId === id);
                if (!matched) return option.label;
                return renderDeviceSelectRow(
                  matched,
                  true,
                  t('settingAgent.envPage.cloud.countSummary', { count: cloudDevices.length }),
                );
              }}
              value={
                selectedCloudDevice ? toDeviceOptionValue(selectedCloudDevice.deviceId) : undefined
              }
              onChange={(next) => {
                if (typeof next !== 'string' || !next.startsWith(DEVICE_VALUE_PREFIX)) return;
                const nextId = next.slice(DEVICE_VALUE_PREFIX.length);
                setPreviewMode(null);
                void selectExecutionTarget('device', nextId);
              }}
            />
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
              variant={'text'}
              onClick={() => navigate('/settings/devices')}
            >
              {t('settingAgent.envPage.cloud.manageShort')}
            </Button>
          </div>
        )}

        {/* Single-line My Devices dropdown */}
        {activeMode === 'device' && (
          <div {...stylex.props(styles.pickerBar)}>
            {hasDeviceChoices ? (
              <Select
                {...stylex.props(styles.pickerSelect)}
                disabled={isPending || !isSelectable}
                optionRender={(option) => option.label}
                options={deviceSelectOptions}
                placeholder={t('settingAgent.envPage.device.listTitle')}
                popupMatchSelectWidth={true}
                value={selectedDeviceSelectValue}
                labelRender={(option) => {
                  if (typeof option.value !== 'string') return option.label;
                  if (option.value === 'local') {
                    return (
                      <Flexbox horizontal align={'center'} gap={8}>
                        <ExecutionTargetIcon size={ICON_SIZE.sm} target={'local'} />
                        <Text fontSize={13} weight={500}>
                          {t('chat:heteroAgent.executionTarget.local')}
                        </Text>
                      </Flexbox>
                    );
                  }
                  const id = option.value.startsWith(DEVICE_VALUE_PREFIX)
                    ? option.value.slice(DEVICE_VALUE_PREFIX.length)
                    : option.value;
                  const matched = connectedDevices.find((d) => d.deviceId === id);
                  if (!matched) return option.label;
                  return renderDeviceSelectRow(
                    matched,
                    true,
                    connectedDevices.length > 0
                      ? t('settingAgent.envPage.device.countSummary', {
                          count: connectedDevices.length,
                        })
                      : undefined,
                  );
                }}
                onChange={(next) => {
                  if (typeof next !== 'string') return;
                  setPreviewMode(null);
                  if (next === 'local') {
                    void selectExecutionTarget('local');
                    return;
                  }
                  if (next.startsWith(DEVICE_VALUE_PREFIX)) {
                    void selectExecutionTarget('device', next.slice(DEVICE_VALUE_PREFIX.length));
                  }
                }}
              />
            ) : (
              <Text fontSize={13} style={{ flex: 1 }} type={'secondary'}>
                {t(
                  isWorkspaceAgent
                    ? 'settingAgent.devicePolicy.noPublicDevice'
                    : 'chat:heteroAgent.executionTarget.noDevices',
                )}
              </Text>
            )}
            <Button
              icon={<Icon icon={SettingsIcon} />}
              size={'small'}
              variant={'text'}
              onClick={() => navigate('/settings/devices')}
            >
              {t('settingAgent.envPage.device.manageDevices')}
            </Button>
          </div>
        )}
      </Flexbox>

      {error ? <AsyncError error={error} variant={'inline'} onRetry={() => void mutate()} /> : null}

      {/* ─── Section 2: Current Device unified card (or empty cloud hero) ─── */}
      {activeMode === 'cloud' && cloudDevices.length === 0 ? (
        canCreateAndBindCloudDevice && managedDeviceFeatured ? (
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
        )
      ) : boundDevice ? (
        <CloudMachineSummaryCard
          canEdit={canEdit}
          device={boundDevice}
          provider={provider}
          onEnvChange={onEnvChange}
        />
      ) : null}

      {/* ─── Section 3: The Agent's default working directory on that device ─── */}
      {activeMode === 'cloud' && selectedCloudDevice && (
        <AgentDefaultWorkingDirectoryCard
          agentId={agentId}
          deviceId={selectedCloudDevice.deviceId}
          executionScope={executionScope}
          isPending={isPending}
          isSelectable={isSelectable}
          target={'device'}
        />
      )}
      {activeMode === 'device' &&
        (target === 'local' ||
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
    </Flexbox>
  );
};

export default AgentEnvironmentPanel;
