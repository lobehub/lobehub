import type { DeviceListItem } from '@lobechat/types';

import { getPlatformLabel } from './getDeviceIcon';

type SearchableDevice = Pick<
  DeviceListItem,
  'architecture' | 'deviceId' | 'enroller' | 'friendlyName' | 'hostname' | 'metadata' | 'platform'
>;

/** The keyword the device list filters on: trimmed and lower-cased, empty when unset. */
export const normalizeDeviceSearch = (keyword: string): string => keyword.trim().toLowerCase();

/**
 * Whether a device card matches the device-list search, case-insensitively, on
 * what its card shows: the name (falling back to hostname, then id), the
 * hostname, the OS line ("macOS · arm64") and who enrolled it. An empty keyword
 * matches every device.
 */
export const matchesDeviceSearch = (device: SearchableDevice, keyword: string): boolean => {
  const needle = normalizeDeviceSearch(keyword);
  if (!needle) return true;

  const fields = [
    device.friendlyName || device.hostname || device.deviceId,
    device.hostname,
    getPlatformLabel(device.platform, device.architecture, device.metadata),
    device.enroller?.fullName,
    device.enroller?.username,
  ];

  return fields.some((field) => !!field && field.toLowerCase().includes(needle));
};
