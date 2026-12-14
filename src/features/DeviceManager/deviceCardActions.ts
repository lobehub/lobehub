import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';

import type { ManagedDeviceStatus } from './managedDeviceStatus';

type CardDevice = Pick<DeviceListItem, 'identitySource' | 'registered' | 'scope'>;

export type DeviceCardHealthVariant = 'loading' | 'meters' | 'offline' | 'sleeping';

export interface DeviceCardViewState {
  displayName: string;
  hasDistinctHostname: boolean;
  healthVariant: DeviceCardHealthVariant;
  runningTopicsReachable: boolean;
}

/**
 * Derives the card's display state: hides the redundant hostname column when
 * the title already shows it, and replaces empty offline meters with a clear
 * offline or sleeping status notice.
 */
export const getDeviceCardViewState = (params: {
  device: Pick<
    DeviceListItem,
    'deviceId' | 'friendlyName' | 'hostname' | 'identitySource' | 'onlineUnknown'
  >;
  managedStatus: ManagedDeviceStatus | null;
  online: boolean;
  usageLoading: boolean;
}): DeviceCardViewState => {
  const { device, managedStatus, online, usageLoading } = params;
  const displayName = device.friendlyName || device.hostname || device.deviceId;
  const hasDistinctHostname = Boolean(device.hostname && device.hostname !== displayName);
  const isConfirmingPresence = Boolean(device.onlineUnknown);

  let healthVariant: DeviceCardHealthVariant = 'meters';
  if (isConfirmingPresence || (online && usageLoading)) {
    healthVariant = 'loading';
  } else if (
    !online &&
    (managedStatus === 'sleeping' ||
      managedStatus === 'stopping' ||
      (!managedStatus && isManagedCloudDevice(device)))
  ) {
    healthVariant = 'sleeping';
  } else if (!online && !managedStatus) {
    healthVariant = 'offline';
  }

  return {
    displayName,
    hasDistinctHostname,
    healthVariant,
    runningTopicsReachable: online || isConfirmingPresence,
  };
};

/**
 * Whether the device card offers "Share to Workspace". Only a registered
 * personal device the user connected can be shared: the share flow asks the
 * machine's desktop app for a workspace identity, and the server refuses a
 * managed cloud device.
 */
export const canOfferDeviceShare = (device: CardDevice): boolean =>
  device.scope === 'personal' && device.registered && !isManagedCloudDevice(device);

/**
 * Locale key (namespace `setting`) of the remove confirmation body. Removing a
 * managed cloud device deletes it. A connected device can register again.
 */
export const removeConfirmDescKey = (
  device: Pick<DeviceListItem, 'identitySource'>,
): 'devices.managed.remove.confirmDesc' | 'devices.remove.confirmDesc' =>
  isManagedCloudDevice(device)
    ? 'devices.managed.remove.confirmDesc'
    : 'devices.remove.confirmDesc';
