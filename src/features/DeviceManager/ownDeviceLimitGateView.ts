import type { DeviceListItem, WorkspacePrivateDeviceItem } from '@lobechat/types';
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
  privateOwnDevices: WorkspacePrivateDeviceItem[];
  removeCount: number;
  removeHeadingKey:
    'devices.ownQuota.gate.removeHeading' | 'devices.ownQuota.gate.removeManyHeading';
  titleKey: 'devices.ownQuota.gate.title' | 'devices.ownQuota.gate.workspaceTitle';
}

/**
 * Pure view-model for the full-quota decision gate inside `DeviceConnectModal`:
 * filters the device list to the occupied own-device pool, computes how many
 * removals free a slot when grandfathered devices exceed the plan cap, and
 * counts private workspace devices owned by other members that the list still
 * hides (for non-admin members; admins receive redacted entries in
 * `privateOwnDevices`).
 */
export const deriveOwnDeviceLimitGateView = ({
  allDevices,
  count,
  limit,
  privateDevices,
  scope,
}: {
  allDevices?: DeviceListItem[];
  count: number;
  limit: number;
  privateDevices?: WorkspacePrivateDeviceItem[];
  scope: 'personal' | 'workspace';
}): OwnDeviceLimitGateView => {
  const isWorkspace = scope === 'workspace';
  const ownDevices = (allDevices ?? []).filter(
    (device) => device.scope === scope && !isManagedCloudDevice(device),
  );
  const privateOwnDevices = isWorkspace
    ? (privateDevices ?? []).filter((device) => !device.isManaged)
    : [];
  const isOverLimit = count > limit;
  const removeCount = Math.max(1, count - limit + 1);
  const hiddenWorkspaceDevices = isWorkspace
    ? Math.max(0, count - ownDevices.length - privateOwnDevices.length)
    : 0;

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
    privateOwnDevices,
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
