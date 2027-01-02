'use client';

import type {
  DeviceExecutionTarget,
  DeviceListItem,
  ExecutionTargetSelectionPolicy,
} from '@lobechat/types';
import { isManagedCloudDevice, isWakeableManagedDevice } from '@lobechat/types';
import {
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the Select value's label span is lobe-ui's, no slot reaches it
  createStaticStyles,
  Flexbox,
  Icon,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { BoxIcon, CloudIcon, LaptopIcon, MonitorOffIcon, RouteIcon } from 'lucide-react';
import { memo } from 'react';

import { ICON_SIZE } from '@/const/iconSize';
import { getDeviceIcon } from '@/features/DeviceManager/getDeviceIcon';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  dot: {
    borderRadius: '50%',
    flex: 'none',
    height: 6,
    width: 6,
  },
  dotOffline: {
    backgroundColor: cssVar.colorTextQuaternary,
  },
  dotOnline: {
    backgroundColor: cssVar.colorSuccess,
    boxShadow: `0 0 0 2px ${cssVar.colorSuccessBg}`,
  },
  dotSleeping: {
    backgroundColor: cssVar.colorInfo,
    boxShadow: `0 0 0 2px ${cssVar.colorInfoBg}`,
  },
  status: {
    alignItems: 'center',
    display: 'inline-flex',
    gap: 6,
  },
  option: {
    alignItems: 'center',
    display: 'flex',
    flex: '1',
    gap: 8,
    minWidth: 0,
  },
  optionDescription: {
    color: cssVar.colorTextDescription,
    fontSize: 12,
    lineHeight: '16px',
  },
  optionIcon: {
    alignItems: 'center',
    backgroundColor: cssVar.colorBgElevated,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: densityTokens['--lobe-density-radius'],
    borderStyle: 'solid',
    borderWidth: 1,
    color: cssVar.colorText,
    display: 'flex',
    flex: 'none',
    height: densityTokens['--lobe-density-icon-box'],
    justifyContent: 'center',
    width: densityTokens['--lobe-density-icon-box'],
  },
  optionName: {
    color: cssVar.colorText,
    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 500,
    lineHeight: '20px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  selectItem: {
    minHeight: densityTokens['--lobe-density-list-row-height'],
  },
  selectPopup: {
    maxWidth: 'calc(100vw - 24px)',
  },
  triggerIcon: {
    alignItems: 'center',
    color: cssVar.colorTextSecondary,
    display: 'flex',
    flex: 'none',
    height: 20,
    justifyContent: 'center',
    width: 20,
  },
  triggerLabel: {
    alignItems: 'center',
    display: 'flex',
    flex: '1',
    gap: 8,
    minWidth: 0,
  },
  triggerName: {
    flex: '1',
    overflow: 'hidden',
    textAlign: 'start',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const fallback = createStaticStyles(({ css }) => ({
  selectValue: css`
    > span {
      display: flex;
      flex: 1;
      min-width: 0;
    }
  `,
}));

export const SHARED_EXECUTION_TARGETS = ['auto', 'device', 'none', 'sandbox'] as const;

export const isSharedExecutionTarget = (
  target: DeviceExecutionTarget | undefined,
): target is Exclude<DeviceExecutionTarget, 'local'> =>
  !!target &&
  SHARED_EXECUTION_TARGETS.includes(target as (typeof SHARED_EXECUTION_TARGETS)[number]);

export const executionTargetValue = (target: DeviceExecutionTarget, deviceId?: string) =>
  target === 'device' && deviceId ? `device:${deviceId}` : `target:${target}`;

/** The targets a picker can choose: `none` is never one of them. */
export type PickableExecutionTarget = Exclude<DeviceExecutionTarget, 'none'>;

const PICKABLE_FIXED_TARGETS = new Set<string>(['auto', 'local', 'sandbox']);

export const parseExecutionTargetValue = (
  value: string,
): { deviceId?: string; target: PickableExecutionTarget } | undefined => {
  if (value.startsWith('device:')) {
    const deviceId = value.slice('device:'.length);
    return deviceId ? { deviceId, target: 'device' } : undefined;
  }

  if (!value.startsWith('target:')) return undefined;
  const target = value.slice('target:'.length);
  return PICKABLE_FIXED_TARGETS.has(target)
    ? { target: target as Exclude<PickableExecutionTarget, 'device'> }
    : undefined;
};

export interface ExecutionTargetSelection {
  deviceId?: string;
  target: DeviceExecutionTarget;
}

/**
 * Resolve the execution target an agent currently points at.
 *
 * Shared by the Agent Profile picker (which renders it) and the Permission page
 * (which can only fix a target that actually resolves) so the two surfaces
 * cannot disagree about what "no environment picked yet" means. A `device`
 * target whose bound device is gone — unshared, deleted, still loading —
 * resolves to `undefined` rather than a dangling selection.
 *
 * `none` is never a selection. A built-in-runtime agent's `none`, like nothing
 * stored, reads as `auto` (`keepsNoneTarget`). A `none` held by an old `fixed`
 * contract, or a heterogeneous agent's pending `none`, is no selection: the
 * author picks a target instead of fixing `none` again.
 */
export const resolveExecutionTargetSelection = ({
  boundDeviceId,
  configuredTarget,
  devices,
  isHeterogeneous,
  selectionPolicy,
}: {
  boundDeviceId?: string;
  configuredTarget?: DeviceExecutionTarget;
  devices: DeviceListItem[];
  isHeterogeneous: boolean;
  selectionPolicy?: ExecutionTargetSelectionPolicy;
}): ExecutionTargetSelection | undefined => {
  if (configuredTarget === 'device') {
    const boundDevice = devices.find((device) => device.deviceId === boundDeviceId);
    return boundDevice ? { deviceId: boundDevice.deviceId, target: 'device' } : undefined;
  }

  if (configuredTarget === 'none')
    return !isHeterogeneous && selectionPolicy !== 'fixed' ? { target: 'auto' } : undefined;

  if (isSharedExecutionTarget(configuredTarget)) return { target: configuredTarget };

  // Heterogeneous agents genuinely have no selection until the author picks one.
  return configuredTarget === undefined && !isHeterogeneous ? { target: 'auto' } : undefined;
};

export const groupExecutionTargetDevices = (devices: DeviceListItem[] | undefined) => ({
  personal: (devices ?? []).filter((device) => device.scope === 'personal'),
  privateWorkspace: (devices ?? []).filter(
    (device) => device.scope === 'workspace' && device.visibility === 'private',
  ),
  publicWorkspace: (devices ?? []).filter(
    (device) => device.scope === 'workspace' && device.visibility === 'public',
  ),
  workspace: (devices ?? []).filter(
    (device) => device.scope === 'workspace' && device.visibility !== 'private',
  ),
});

/**
 * The devices an agent's runs can actually reach.
 *
 * A deviceId encodes the identity it was enrolled under
 * (`sha256(machineUUID + userId)` for personal, `… + workspace:<id>` for
 * workspace), so the two pools are not interchangeable: a workspace agent
 * cannot resolve a personal machine, nor a personal agent a workspace one.
 * Offering the other pool would let a user pin a machine the run can never use
 * — and a Task makes that worse than a chat, because its scheduled runs execute
 * under the workspace principal rather than whoever is looking at it.
 *
 * Order is the picker's: the workspace pool lists private rows before public
 * ones, the personal pool is flat.
 */
export const devicePoolForAgent = (
  devices: DeviceListItem[] | undefined,
  workspaceAgent: boolean,
): DeviceListItem[] => {
  const { personal, privateWorkspace, workspace } = groupExecutionTargetDevices(devices);

  return workspaceAgent ? [...privateWorkspace, ...workspace] : personal;
};

/**
 * The devices a Task may pin.
 *
 * A Task's scheduled runs execute as its creator, and a private workspace
 * device resolves only for the member who enrolled it
 * (`DeviceModel.findWorkspaceDeviceById`). The private rows in a device list
 * are only ever the caller's own, so they are pinnable exactly when the caller
 * is the task's creator (`includeOwnPrivate`) — creating it, or editing their
 * own task. A collaborator editing someone else's task gets the public pool
 * only: their private machine is one the creator's runs can never reach.
 */
export const devicePoolForTask = (
  devices: DeviceListItem[] | undefined,
  workspaceAgent: boolean,
  { includeOwnPrivate }: { includeOwnPrivate: boolean },
): DeviceListItem[] => {
  if (!workspaceAgent || includeOwnPrivate) return devicePoolForAgent(devices, workspaceAgent);

  return groupExecutionTargetDevices(devices).publicWorkspace;
};

/**
 * This machine's private row in the workspace pool, if it has one — the row
 * auto-enrollment creates. `localMachineIds` are the ids this desktop holds
 * (`useLocalMachineDeviceIds`); only the workspace one can match. A row shared
 * as public is a team device: picking it is a shared binding, so it never
 * stands in for "this machine".
 */
export const findOwnWorkspaceDevice = (
  devices: DeviceListItem[] | undefined,
  localMachineIds: string[],
): DeviceListItem | undefined =>
  devices?.find(
    (device) =>
      device.scope === 'workspace' &&
      device.visibility === 'private' &&
      localMachineIds.includes(device.deviceId),
  );

interface ExecutionTargetIconProps {
  devicePlatform?: string | null;
  isCloud?: boolean;
  size?: number;
  target: DeviceExecutionTarget;
}

export const ExecutionTargetIcon = memo<ExecutionTargetIconProps>(
  ({ devicePlatform, isCloud, size = ICON_SIZE.sm, target }) => {
    switch (target) {
      case 'auto': {
        // A route, not a device family: `auto` routes each run to one of the
        // user's devices, and the device family already stands for My Devices.
        // Not sparkles either: they read as an AI mode next to the model picker.
        return <Icon icon={RouteIcon} size={size} />;
      }
      case 'device': {
        if (isCloud) return <Icon icon={CloudIcon} size={size} />;
        return <>{getDeviceIcon(devicePlatform, size)}</>;
      }
      case 'local': {
        return <Icon icon={LaptopIcon} size={size} />;
      }
      case 'none': {
        return <Icon icon={MonitorOffIcon} size={size} />;
      }
      case 'sandbox': {
        return <Icon icon={BoxIcon} size={size} />;
      }
    }
  },
);

ExecutionTargetIcon.displayName = 'ExecutionTargetPicker.ExecutionTargetIcon';

interface ExecutionTargetDeviceStatusProps {
  offlineLabel: string;
  online: boolean;
  onlineLabel: string;
  /** Sleeping managed cloud machine that wakes on demand. */
  sleeping?: boolean;
  sleepingLabel?: string;
  /**
   * Shown instead of offline for a row restored from the persisted device list
   * (`onlineUnknown`): its `online: false` is a placeholder until the server
   * confirms presence.
   */
  unknown?: boolean;
  unknownLabel: string;
}

const dotStyle = ({
  online,
  sleeping,
  unknown,
}: Pick<ExecutionTargetDeviceStatusProps, 'online' | 'sleeping' | 'unknown'>) => {
  if (unknown) return styles.dotOffline;
  if (online) return styles.dotOnline;
  if (sleeping) return styles.dotSleeping;
  return styles.dotOffline;
};

export const ExecutionTargetDeviceStatus = memo<ExecutionTargetDeviceStatusProps>(
  ({ offlineLabel, online, onlineLabel, sleeping, sleepingLabel, unknown, unknownLabel }) => (
    <span {...stylex.props(styles.status)}>
      <span aria-hidden {...stylex.props(styles.dot, dotStyle({ online, sleeping, unknown }))} />
      <span>
        {unknown
          ? unknownLabel
          : online
            ? onlineLabel
            : sleeping && sleepingLabel
              ? sleepingLabel
              : offlineLabel}
      </span>
    </span>
  ),
);

ExecutionTargetDeviceStatus.displayName = 'ExecutionTargetPicker.ExecutionTargetDeviceStatus';

/** Select slots for execution-environment pickers that render {@link ExecutionTargetLabel}. */
export const executionTargetSelectClassNames = {
  item: stylex.props(styles.selectItem).className,
  popup: stylex.props(styles.selectPopup).className,
  value: fallback.selectValue,
};

interface ExecutionTargetLabelProps {
  compact?: boolean;
  description: string;
  device?: DeviceListItem;
  label: string;
  offlineLabel: string;
  onlineLabel: string;
  sleepingLabel?: string;
  target: DeviceExecutionTarget;
  unknownLabel: string;
}

export const ExecutionTargetLabel = memo<ExecutionTargetLabelProps>(
  ({
    compact,
    description,
    device,
    label,
    offlineLabel,
    onlineLabel,
    sleepingLabel,
    target,
    unknownLabel,
  }) => {
    const sleeping = !!device && isWakeableManagedDevice(device);
    const icon = (
      <ExecutionTargetIcon
        devicePlatform={device?.platform}
        isCloud={!!device && isManagedCloudDevice(device)}
        target={target}
      />
    );
    const secondary = device ? (
      <ExecutionTargetDeviceStatus
        offlineLabel={offlineLabel}
        online={device.online}
        onlineLabel={onlineLabel}
        sleeping={sleeping}
        sleepingLabel={sleepingLabel}
        unknown={device.onlineUnknown}
        unknownLabel={unknownLabel}
      />
    ) : (
      description
    );

    if (compact) {
      return (
        <span {...stylex.props(styles.triggerLabel)}>
          <span aria-hidden {...stylex.props(styles.triggerIcon)}>
            {icon}
          </span>
          <span {...stylex.props(styles.triggerName)}>{label}</span>
          {device ? <span {...stylex.props(styles.optionDescription)}>{secondary}</span> : null}
        </span>
      );
    }

    return (
      <span {...stylex.props(styles.option)}>
        <span aria-hidden {...stylex.props(styles.optionIcon)}>
          {icon}
        </span>
        <Flexbox flex={1} style={{ minWidth: 0 }}>
          <span {...stylex.props(styles.optionName)}>{label}</span>
          <span {...stylex.props(styles.optionDescription)}>{secondary}</span>
        </Flexbox>
      </span>
    );
  },
);

ExecutionTargetLabel.displayName = 'ExecutionTargetPicker.ExecutionTargetLabel';
