import type { DeviceListItem, WorkspacePrivateDeviceItem } from '@lobechat/types';

import { getPlatformLabel } from './getDeviceIcon';

type SearchableDevice = Pick<
  DeviceListItem,
  'architecture' | 'deviceId' | 'enroller' | 'friendlyName' | 'hostname' | 'metadata' | 'platform'
>;

type SearchablePrivateDevice = Pick<WorkspacePrivateDeviceItem, 'enroller' | 'platform'>;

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

/**
 * Whether a redacted private workspace device matches the search keyword.
 * Only checks the non-sensitive fields actually rendered on the redacted card:
 * who enrolled it and its coarse OS label.
 */
export const matchesPrivateDeviceSearch = (
  device: SearchablePrivateDevice,
  keyword: string,
): boolean => {
  const needle = normalizeDeviceSearch(keyword);
  if (!needle) return true;

  const fields = [
    getPlatformLabel(device.platform),
    device.enroller.fullName,
    device.enroller.username,
  ];

  return fields.some((field) => !!field && field.toLowerCase().includes(needle));
};
