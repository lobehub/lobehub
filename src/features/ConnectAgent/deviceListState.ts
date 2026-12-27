import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice, isWakeableManagedDevice } from '@lobechat/types';

export type DeviceListState = 'empty' | 'error' | 'loading' | 'ready';

export const getScanDeviceOption = (device: DeviceListItem) => {
  if (device.onlineUnknown)
    return { disabled: true, label: 'heteroAgent.executionTarget.presenceChecking' } as const;
  if (device.online) return { disabled: false, label: 'connectAgent.create.online' } as const;
  if (isWakeableManagedDevice(device))
    return { disabled: false, label: 'heteroAgent.executionTarget.wakesWhenUsed' } as const;
  return { disabled: true, label: 'connectAgent.create.offline' } as const;
};

interface GetDeviceListStateOptions {
  /** The last device-list request failed. */
  error?: unknown;
  hasDevices: boolean;
  /**
   * The server answered this session. A stored copy without rows for this
   * pool may be stale or capped, so it is not proof the pool is empty.
   */
  isConfirmed: boolean;
  isFetching: boolean;
}

export const getDeviceListState = ({
  error,
  hasDevices,
  isConfirmed,
  isFetching,
}: GetDeviceListStateOptions): DeviceListState => {
  if (hasDevices) return 'ready';
  if (isFetching) return 'loading';
  // Unconfirmed and the request failed: say so instead of an endless skeleton.
  if (!isConfirmed) return error ? 'error' : 'loading';
  return 'empty';
};

/**
 * Whether the picker would list this device: inside a workspace only the
 * workspace's own devices are connectable.
 */
export const isListableDevice = (
  device: DeviceListItem,
  restrictToWorkspace: boolean,
  ownMachinesOnly = false,
) =>
  (!restrictToWorkspace || device.scope === 'workspace') &&
  (!ownMachinesOnly || !isManagedCloudDevice(device));

export interface ConnectTargetPlan {
  createTarget: { deviceId: string; kind: 'device' } | { deviceId?: string; kind: 'local' };
  /**
   * When creating a local agent inside a workspace where this machine is a personal
   * or private device, the shared agent row stays unbound (to avoid
   * `WorkspaceAgentRequiresWorkspaceDevice`) and the caller's per-user device override
   * records this deviceId instead.
   */
  workspaceOverrideDeviceId?: string;
}

export const resolveConnectTargetPlan = (params: {
  activeWorkspaceId?: string | null;
  localDeviceId?: string;
  localRow?: Pick<DeviceListItem, 'deviceId' | 'scope' | 'visibility'>;
  target: { device: Pick<DeviceListItem, 'deviceId'>; kind: 'device' } | { kind: 'local' };
}): ConnectTargetPlan => {
  const { activeWorkspaceId, localDeviceId, localRow, target } = params;
  if (target.kind === 'device') {
    return { createTarget: { deviceId: target.device.deviceId, kind: 'device' } };
  }

  const localIsPublicWorkspaceDevice =
    Boolean(activeWorkspaceId) &&
    localRow?.scope === 'workspace' &&
    localRow?.visibility === 'public' &&
    Boolean(localRow?.deviceId);

  if (localIsPublicWorkspaceDevice && localRow?.deviceId) {
    return { createTarget: { deviceId: localRow.deviceId, kind: 'device' } };
  }

  if (activeWorkspaceId) {
    return {
      createTarget: { kind: 'local' },
      ...(localDeviceId ? { workspaceOverrideDeviceId: localDeviceId } : {}),
    };
  }

  return {
    createTarget: localDeviceId ? { deviceId: localDeviceId, kind: 'local' } : { kind: 'local' },
  };
};
