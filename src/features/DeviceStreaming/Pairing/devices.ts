import type { DeviceListItem } from '@lobechat/types';

import { getChannelKind } from '@/features/DeviceManager/channelKind';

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
