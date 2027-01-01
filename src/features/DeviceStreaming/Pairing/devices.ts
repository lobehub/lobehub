import type { DeviceListItem } from '@lobechat/types';

import { getChannelKind } from '@/features/DeviceManager/channelKind';
import type { UnattendedViewer } from '@/services/electron/streaming';

/** What the pairing UI calls a device. */
export const deviceName = (device: DeviceListItem) =>
  device.friendlyName || device.hostname || device.deviceId;

/**
 * The account's other LobeHub desktops, the devices a computer can be paired with: personal rows
 * whose app reported a version, or that are connected as a desktop now.
 */
export const pairableDevices = (devices: DeviceListItem[] | undefined, currentDeviceId?: string) =>
  (devices ?? []).filter(
    (device) =>
      device.scope === 'personal' &&
      device.deviceId !== currentDeviceId &&
      (!!device.metadata?.appVersion ||
        (device.channels ?? []).some((channel) => getChannelKind(channel.channel) === 'desktop')),
  );

/**
 * Grants this computer keeps that no listed device accounts for: a device gone from the account, one
 * the list does not count as a desktop, or every grant while the list is missing. Each must still be
 * shown, or nobody could revoke it.
 */
export const unlistedGrants = (
  grants: UnattendedViewer[] | undefined,
  listed: Pick<DeviceListItem, 'deviceId'>[] | undefined,
) => {
  if (!listed) return grants ?? [];
  const ids = new Set(listed.map((device) => device.deviceId));
  return (grants ?? []).filter((grant) => !ids.has(grant.deviceId));
};
