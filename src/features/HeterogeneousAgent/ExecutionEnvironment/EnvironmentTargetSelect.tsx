'use client';

import { isDesktop } from '@lobechat/const';
import { HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import {
  agentDisplayName,
  type DeviceExecutionTarget,
  type DeviceListItem,
  isCodingPlanDevice,
} from '@lobechat/types';
import {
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
import { SettingsIcon, UsersIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import ManagedDeviceCreateEntry from '@/business/client/features/ManagedDeviceCreateEntry';
import { resolveAgentManagedDeviceVisibility } from '@/features/DeviceManager/BindAgent';
import { isCurrentMachineDevice, useCurrentMachine } from '@/features/DeviceManager/devicePicker';
import { OfflineDevicesToggle } from '@/features/DeviceManager/OfflineDevicesToggle';
import { SelectActionRow, SelectRowIcon } from '@/features/DeviceManager/SelectRow';
import {
  devicePoolForAgent,
  ExecutionTargetIcon,
  executionTargetSelectClassNames,
  executionTargetValue,
  parseExecutionTargetValue,
} from '@/features/ExecutionTargetPicker';
import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { isHeterogeneousSandboxExecutionAvailable } from '@/helpers/executionTarget';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useAgentStore } from '@/store/agent';
import { useDeviceList } from '@/store/device';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { getEnvironmentDeviceStatus, groupEnvironmentTargets } from './environmentTargets';
import type { ExecutionScope, ScopedTarget } from './executionScope';
import { getTargetSelectValue } from './heteroTargetSelection';

const FOLLOW_VALUE = 'follow';
/** Long lists get a search box; a short one is quicker to scan. */
const SEARCH_THRESHOLD = 7;

const styles = stylex.create({
  footerButton: {
    alignItems: 'center',
    backgroundColor: { ':hover': cssVar.colorFillTertiary, 'default': 'transparent' },
    borderRadius: cssVar.borderRadius,
    borderStyle: 'none',
    color: cssVar.colorTextSecondary,
    cursor: 'pointer',
    display: 'flex',
    fontSize: 14,
    gap: 8,
    paddingBlock: 6,
    paddingInline: 8,
    textAlign: 'start',
    width: '100%',
  },
  // Lets a long name shorten instead of pushing the status out of the list.
  itemText: { minWidth: 0 },
  groupHint: { color: cssVar.colorTextTertiary, fontWeight: 400, marginInlineStart: 8 },
  // The Select sets its fixed width as an inline min-width too, which would beat
  // the popup's max-width and push the row ends off a phone screen.
  popup: { minWidth: '0 !important' },
  select: { flex: '1', minWidth: 200 },
});

// Every row here is a single line, so it keeps the Select's own row height
// instead of the taller one the two-line pickers need.
const selectClassNames = {
  itemText: stylex.props(styles.itemText).className,
  popup: `${executionTargetSelectClassNames.popup} ${stylex.props(styles.popup).className}`,
  value: executionTargetSelectClassNames.value,
};

/**
 * `deviceName` names a machine created a moment ago: the device list this page
 * holds was read before it existed.
 */
export type EnvironmentPick = (ScopedTarget & { deviceName?: string }) | 'follow';

interface EnvironmentTargetSelectProps {
  agentId: string;
  disabled?: boolean;
  /** "Only me" offers following the workspace default, named here. */
  followName?: string;
  /** Ties the row's visible label to the trigger. */
  id: string;
  onPick: (pick: EnvironmentPick) => void;
  /** The heterogeneous runtime; absent for a LobeHub agent. */
  providerType?: string;
  scope?: ExecutionScope;
  /** Absent while "Only me" follows the workspace default. */
  value?: Partial<ScopedTarget>;
}

/**
 * Every place an agent can run, in one list: cloud machines, connected devices
 * and the cloud sandbox, each group saying what choosing it means. Opening the
 * list changes nothing; only picking a row does.
 */
const EnvironmentTargetSelect = ({
  agentId,
  disabled,
  followName,
  id,
  onPick,
  providerType,
  scope,
  value,
}: EnvironmentTargetSelectProps) => {
  const { t } = useTranslation(['setting', 'chat', 'device']);
  const isMobile = useIsMobile();
  const navigate = useWorkspaceAwareNavigate();
  const currentMachine = useCurrentMachine();
  const [open, setOpen] = useState(false);
  const [showOffline, setShowOffline] = useState(false);
  const [search, setSearch] = useState('');
  const agent = useAgentStore((s) => s.agentMap[agentId]);
  const { canManageAgent } = useAgentManagementAccess(agentId);
  const isWorkspaceAgent = !!agent?.workspaceId;
  const managedDevicesEnabled = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const { data: devices, isConfirmed, isLoading } = useDeviceList();

  const builtin = !providerType;
  const supportsSandbox = isHeterogeneousSandboxExecutionAvailable(providerType);
  const follows = followName !== undefined;
  const pool = devicePoolForAgent(devices, isWorkspaceAgent);
  const groups = groupEnvironmentTargets({
    currentMachine,
    pickedDeviceId: value?.target === 'device' ? value.deviceId : undefined,
    pool,
    scope,
  });

  const deviceName = (device: DeviceListItem) => {
    const name = device.friendlyName || device.hostname || device.deviceId;
    return isCurrentMachineDevice(device, currentMachine)
      ? `${name} · ${t('device:picker.thisDevice')}`
      : name;
  };

  const renderRow = (
    icon: ReactNode,
    name: string,
    extra?: ReactNode,
    options: {
      /** A built-in choice's short name; only the note after it gives way. */
      fixedName?: boolean;
      status?: { color: string; label: string };
    } = {},
  ) => (
    <Flexbox
      horizontal
      align={'center'}
      gap={8}
      style={{ minWidth: 0, width: '100%' }}
      title={options.status?.label}
    >
      <SelectRowIcon status={options.status}>{icon}</SelectRowIcon>
      <Text ellipsis style={options.fixedName ? { flex: 'none' } : undefined} weight={500}>
        {name}
      </Text>
      {extra}
    </Flexbox>
  );

  // The status is a dot on the icon, named on hover. Only a machine with a
  // problem also says so in words.
  const renderDevice = (device: DeviceListItem) => {
    const status = getEnvironmentDeviceStatus(device);

    return renderRow(
      <ExecutionTargetIcon
        devicePlatform={device.platform}
        isCloud={groups.cloud.includes(device)}
        target={'device'}
      />,
      deviceName(device),
      <>
        {isCodingPlanDevice(device) && (
          <Tag color={'purple'} size={'small'} style={{ flex: 'none' }}>
            {t('chat:heteroAgent.executionTarget.codingPlanTag')}
          </Tag>
        )}
        {status.isProblem && (
          <Text
            fontSize={12}
            style={{ color: status.color, flex: 'none', marginInlineStart: 'auto' }}
          >
            {t(status.labelKey)}
          </Text>
        )}
      </>,
      { status: { color: status.color, label: t(status.labelKey) } },
    );
  };

  const fixedTargets: Record<'auto' | 'local' | 'sandbox', { extra?: ReactNode; name: string }> = {
    auto: {
      extra: (
        <Text ellipsis fontSize={12} type={'secondary'}>
          {t('chat:heteroAgent.executionTarget.autoDesc')}
        </Text>
      ),
      name: t('chat:heteroAgent.executionTarget.auto'),
    },
    local: { name: t('chat:heteroAgent.executionTarget.local') },
    sandbox: {
      extra: supportsSandbox ? (
        <Tag color={'green'} size={'small'}>
          {t('settingAgent.envPage.modes.sandbox.badge')}
        </Tag>
      ) : (
        <Text ellipsis fontSize={12} type={'secondary'}>
          {t('chat:heteroAgent.executionTarget.sandboxUnsupported', {
            name: HETEROGENEOUS_TYPE_LABELS[providerType as keyof typeof HETEROGENEOUS_TYPE_LABELS],
          })}
        </Text>
      ),
      name: t('settingAgent.envPage.modes.sandbox.title'),
    },
  };
  const renderFixed = (target: 'auto' | 'local' | 'sandbox') =>
    renderRow(
      <ExecutionTargetIcon target={target} />,
      fixedTargets[target].name,
      fixedTargets[target].extra,
      { fixedName: true },
    );

  const fixedOption = (
    target: 'auto' | 'local' | 'sandbox',
    optionDisabled = false,
  ): SelectOption<string> => ({
    disabled: optionDisabled,
    label: renderFixed(target),
    title: fixedTargets[target].name,
    value: executionTargetValue(target),
  });
  // A stored copy of the list may still hold removed devices: show its rows, but
  // only a confirmed one can be picked.
  const deviceOption = (device: DeviceListItem): SelectOption<string> => ({
    disabled: !isConfirmed,
    label: renderDevice(device),
    title: deviceName(device),
    value: executionTargetValue('device', device.deviceId),
  });
  const groupLabel = (title: string, hint: string) => (
    <span>
      {title}
      <span {...stylex.props(styles.groupHint)}>{hint}</span>
    </span>
  );

  const renderFollow = () =>
    renderRow(<Icon icon={UsersIcon} />, t('settingAgent.envScope.followDefault.title'));

  const showsLocal = isDesktop && scope !== 'workspace';
  const connectedOptions = [
    ...(showsLocal ? [fixedOption('local')] : []),
    ...groups.connected.map(deviceOption),
  ];
  const offlineExpanded = showOffline || !!search.trim();
  // Group labels carry the rows that act instead of selecting.
  const actionGroup = (content: ReactNode) => ({
    label: <SelectActionRow>{content}</SelectActionRow>,
    options: [],
  });

  const options: SelectOptions<string> = [
    ...(follows
      ? [
          {
            label: renderRow(
              <Icon icon={UsersIcon} />,
              t('settingAgent.envScope.followDefault.title'),
              <Text ellipsis fontSize={12} type={'secondary'}>
                {followName}
              </Text>,
            ),
            title: t('settingAgent.envScope.followDefault.title'),
            value: FOLLOW_VALUE,
          },
        ]
      : []),
    ...(builtin ? [fixedOption('auto')] : []),
    ...(groups.cloud.length > 0 || managedDevicesEnabled
      ? [
          {
            label: groupLabel(
              t('settingAgent.envPage.modes.cloud.title'),
              t('settingAgent.envPage.modes.cloud.desc'),
            ),
            options: groups.cloud.map(deviceOption),
          },
        ]
      : []),
    ...(managedDevicesEnabled
      ? [
          actionGroup(
            <ManagedDeviceCreateEntry
              defaultName={agent ? agentDisplayName(agent, '') || undefined : undefined}
              placement={'menuFooter'}
              scope={isWorkspaceAgent ? 'workspace' : 'personal'}
              surface={'agent_env'}
              visibility={resolveAgentManagedDeviceVisibility({
                agentVisibility: agent?.visibility,
                canManageAgent,
                isWorkspaceAgent,
                scope,
              })}
              onBeforeOpen={() => setOpen(false)}
              onCreated={({ deviceId, friendlyName }) =>
                onPick({
                  deviceId,
                  deviceName: friendlyName || t('settingAgent.envPage.modes.cloud.title'),
                  target: 'device',
                })
              }
            />,
          ),
        ]
      : []),
    {
      label: groupLabel(
        t(
          scope === 'workspace'
            ? 'chat:heteroAgent.executionTarget.workspaceGroup'
            : 'settingAgent.envPage.modes.device.title',
        ),
        t('settingAgent.envPage.modes.device.desc'),
      ),
      options:
        connectedOptions.length > 0
          ? connectedOptions
          : [
              {
                disabled: true,
                label: (
                  <Text type={'secondary'}>
                    {isLoading || !isConfirmed
                      ? t('chat:heteroAgent.executionTarget.loading')
                      : t(
                          isWorkspaceAgent
                            ? 'settingAgent.devicePolicy.noPublicDevice'
                            : 'chat:heteroAgent.executionTarget.noDevices',
                        )}
                  </Text>
                ),
                title: '',
                value: 'status:empty',
              },
            ],
    },
    ...(groups.offline.length > 0
      ? [
          {
            label: (
              <SelectActionRow>
                <OfflineDevicesToggle
                  count={groups.offline.length}
                  expanded={offlineExpanded}
                  onToggle={() => setShowOffline((v) => !v)}
                />
              </SelectActionRow>
            ),
            options: offlineExpanded ? groups.offline.map(deviceOption) : [],
          },
        ]
      : []),
    {
      label: groupLabel(
        t('settingAgent.envPage.modes.sandbox.title'),
        t('settingAgent.envPage.modes.sandbox.desc'),
      ),
      options: [fixedOption('sandbox', !supportsSandbox)],
    },
    actionGroup(
      <button
        type={'button'}
        {...stylex.props(styles.footerButton)}
        onClick={() => {
          setOpen(false);
          navigate('/settings/devices');
        }}
      >
        <SelectRowIcon>
          <Icon icon={SettingsIcon} />
        </SelectRowIcon>
        {t('settingAgent.envPage.device.manageDevices')}
      </button>,
    ),
  ];

  const selectValue = value?.target
    ? getTargetSelectValue(value.target as DeviceExecutionTarget, value.deviceId, { builtin })
    : follows
      ? FOLLOW_VALUE
      : undefined;

  return (
    <Select
      {...stylex.props(styles.select)}
      classNames={selectClassNames}
      disabled={disabled}
      id={id}
      open={open}
      optionRender={(option) => option.label}
      options={options}
      placeholder={t('settingAgent.devicePolicy.selectTarget')}
      popupMatchSelectWidth={isMobile || 420}
      showSearch={pool.length > SEARCH_THRESHOLD}
      value={selectValue}
      filterOption={(input, option) =>
        (option.title ?? '').toLowerCase().includes(input.trim().toLowerCase())
      }
      labelRender={(option) => {
        if (option.value === FOLLOW_VALUE) return renderFollow();
        const selection =
          typeof option.value === 'string' ? parseExecutionTargetValue(option.value) : undefined;
        if (!selection) return option.label;
        if (selection.target !== 'device') return renderFixed(selection.target);
        const device = pool.find((item) => item.deviceId === selection.deviceId);
        if (device) return renderDevice(device);
        // Removed, unshared or still loading: say so instead of a raw id.
        return t(
          isConfirmed
            ? 'chat:heteroAgent.executionTarget.unknownDevice'
            : 'chat:heteroAgent.executionTarget.loading',
        );
      }}
      onSearch={setSearch}
      onChange={(next) => {
        if (typeof next !== 'string' || next === selectValue) return;
        if (next === FOLLOW_VALUE) {
          onPick('follow');
          return;
        }
        const selection = parseExecutionTargetValue(next);
        if (selection) onPick(selection);
      }}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setSearch('');
          setShowOffline(false);
        }
      }}
    />
  );
};

export default EnvironmentTargetSelect;
