import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';

export interface OwnDeviceLimitGateView {
  descKey:
    | 'devices.ownQuota.gate.desc'
    | 'devices.ownQuota.gate.overDesc'
    | 'devices.ownQuota.gate.workspaceDesc'
    | 'devices.ownQuota.gate.workspaceOverDesc';
  hiddenWorkspaceDevices: number;
  isOverLimit: boolean;
  ownDevices: DeviceListItem[];
  removeCount: number;
  removeHeadingKey:
    'devices.ownQuota.gate.removeHeading' | 'devices.ownQuota.gate.removeManyHeading';
  titleKey: 'devices.ownQuota.gate.title' | 'devices.ownQuota.gate.workspaceTitle';
}

/**
 * Pure view-model for the full-quota decision gate inside `DeviceConnectModal`:
 * filters the device list to the occupied own-device pool (personal own devices,
 * or collaborative PUBLIC own devices in a workspace — private workspace
 * devices do not consume workspace slots) and computes how many removals free a
 * slot when grandfathered devices exceed the plan cap.
 */
export const deriveOwnDeviceLimitGateView = ({
  allDevices,
  count,
  limit,
  scope,
}: {
  allDevices?: DeviceListItem[];
  count: number;
  limit: number;
  scope: 'personal' | 'workspace';
}): OwnDeviceLimitGateView => {
  const isWorkspace = scope === 'workspace';
  const ownDevices = (allDevices ?? []).filter(
    (device) =>
      device.scope === scope &&
      !isManagedCloudDevice(device) &&
      (!isWorkspace || device.visibility === 'public'),
  );
  const isOverLimit = count > limit;
  const removeCount = Math.max(1, count - limit + 1);
  const hiddenWorkspaceDevices = 0;

  return {
    descKey: isWorkspace
      ? isOverLimit
        ? 'devices.ownQuota.gate.workspaceOverDesc'
        : 'devices.ownQuota.gate.workspaceDesc'
      : isOverLimit
        ? 'devices.ownQuota.gate.overDesc'
        : 'devices.ownQuota.gate.desc',
    hiddenWorkspaceDevices,
    isOverLimit,
    ownDevices,
    removeCount,
    removeHeadingKey: isOverLimit
      ? 'devices.ownQuota.gate.removeManyHeading'
      : 'devices.ownQuota.gate.removeHeading',
    titleKey: isWorkspace ? 'devices.ownQuota.gate.workspaceTitle' : 'devices.ownQuota.gate.title',
  };
};

/**
 * Parse the `?connect=` query parameter on `/settings/devices` (used by CLI
 * registration failures and desktop gateway limit toasts).
 */
export const parseConnectModalParam = (
  value: string | null,
): { initialTab?: 'cli' | 'desktop'; open: boolean } => {
  if (!value) return { open: false };
  if (value === 'cli' || value === 'desktop') return { initialTab: value, open: true };
  return { open: true };
};
