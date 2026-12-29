import type { DeviceListItem } from '@lobechat/types';
import { DEVICE_REMOTE_CONTROL_METADATA_KEY } from '@lobechat/types';

import { getChannelKind } from '@/features/DeviceManager/channelKind';
import { canHostStream } from '@/store/device';

interface RemoteViewInput {
  currentDeviceId?: string;
  device?: DeviceListItem;
  isDesktop: boolean;
  labEnabled: boolean;
}

/**
 * What "Remote view" does for a device: `stream` it, explain how to `turnOn` remote control (a
 * Windows PC whose LobeHub supports it but has it off), or nothing (the entry is absent: another
 * platform, an older LobeHub, offline).
 */
export const remoteViewMode = ({
  currentDeviceId,
  device,
  isDesktop,
  labEnabled,
}: RemoteViewInput): 'stream' | 'turnOn' | undefined => {
  if (!isDesktop || !labEnabled || !device || device.deviceId === currentDeviceId) return undefined;
  if (canHostStream(device)) return 'stream';
  // Same conditions as streaming, but the PC reports remote control off instead.
  const reachable =
    device.scope === 'personal' &&
    device.online &&
    (device.channels ?? []).some((channel) => getChannelKind(channel.channel) === 'desktop');
  if (reachable && device.metadata?.[DEVICE_REMOTE_CONTROL_METADATA_KEY] === 'off') return 'turnOn';
  return undefined;
};

export const isRemoteViewAvailable = (input: RemoteViewInput): boolean =>
  remoteViewMode(input) === 'stream';
