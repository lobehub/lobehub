import type { DeviceListItem, DeviceScope } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';

import { getDeviceKind, getPlatformLabel } from './getDeviceIcon';

/**
 * The one quiet line under a device card's name: what the machine is and, when the name alone is
 * ambiguous, which one. The OS without its architecture, a cloud machine's size, the hostname when
 * the card is titled by another name, and the id fragment two same-named devices need. Architecture,
 * client kinds and connection counts stay on the detail page: they never decide which card to open.
 */
export const deviceMetaParts = (params: {
  device: Pick<DeviceListItem, 'hostname' | 'identitySource' | 'metadata' | 'platform'>;
  hasDistinctHostname: boolean;
  idFragment?: string;
  managedSpecLabel?: string;
}): string[] => {
  const { device, hasDistinctHostname, idFragment, managedSpecLabel } = params;
  const isManaged = isManagedCloudDevice(device);
  return [
    getPlatformLabel(device.platform, null, device.metadata),
    isManaged ? managedSpecLabel : undefined,
    !isManaged && hasDistinctHostname ? (device.hostname ?? undefined) : undefined,
    idFragment ? `#${idFragment}` : undefined,
  ].filter((part): part is string => !!part);
};

/**
 * Whether the personal device list offers LobeHub Remote: the desktop build ships it (macOS only)
 * and the account has another computer it could show. A cloud machine is not one: Remote opens
 * desktops and apps of the person's own computers.
 */
export const shouldOfferRemoteApp = (params: {
  available: boolean;
  currentDeviceId?: string;
  devices: Pick<DeviceListItem, 'deviceId' | 'identitySource' | 'platform'>[];
  scope: DeviceScope;
}): boolean => {
  const { available, currentDeviceId, devices, scope } = params;
  if (!available || scope !== 'personal') return false;
  return devices.some(
    (device) =>
      device.deviceId !== currentDeviceId &&
      !isManagedCloudDevice(device) &&
      getDeviceKind(device.platform) === 'desktop',
  );
};

/** The device list with the machine the user is on moved to the front, the rest in their order. */
export const pinCurrentDevice = <T extends Pick<DeviceListItem, 'deviceId'>>(
  devices: T[],
  currentDeviceId?: string,
): T[] => {
  if (!currentDeviceId) return devices;
  const index = devices.findIndex((device) => device.deviceId === currentDeviceId);
  if (index <= 0) return devices;
  return [devices[index], ...devices.slice(0, index), ...devices.slice(index + 1)];
};
