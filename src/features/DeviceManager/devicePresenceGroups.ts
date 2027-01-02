import type { DeviceListItem } from '@lobechat/types';

export interface DevicePresenceGroups {
  offline: DeviceListItem[];
  online: DeviceListItem[];
}

/**
 * Online devices first, offline below, for a list of someone's own computers:
 * the ones that can take a run now are the ones looked for. `null` when there
 * is nothing to split (all in one group) or presence is not known yet.
 */
export const groupDevicesByPresence = (devices: DeviceListItem[]): DevicePresenceGroups | null => {
  if (devices.some((device) => device.onlineUnknown)) return null;
  const online = devices.filter((device) => (device.channels ?? []).length > 0);
  const offline = devices.filter((device) => (device.channels ?? []).length === 0);
  if (online.length === 0 || offline.length === 0) return null;
  return { offline, online };
};
