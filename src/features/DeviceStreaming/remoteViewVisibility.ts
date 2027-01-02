import type { DeviceListItem } from '@lobechat/types';
import { DEVICE_REMOTE_CONTROL_METADATA_KEY } from '@lobechat/types';

import { getChannelKind } from '@/features/DeviceManager/channelKind';
import { canHostStream } from '@/store/device';

interface RemoteViewInput {
  /** The server is LobeHub Cloud (`enableBusinessFeatures`); a self-hosted one offers no remote view. */
  cloud: boolean;
  currentDeviceId?: string;
  device?: DeviceListItem;
  isDesktop: boolean;
  labEnabled: boolean;
}

/**
 * What "Remote view" does for a device: `stream` it, explain how to `turnOn` remote control (a
 * Windows PC whose LobeHub supports it but has it off), say that `otherUser` (another Windows user)
 * is at that PC, or nothing (the entry is absent: another platform, an older LobeHub, offline).
 */
export const remoteViewMode = ({
  cloud,
  currentDeviceId,
  device,
  isDesktop,
  labEnabled,
}: RemoteViewInput): 'otherUser' | 'stream' | 'turnOn' | undefined => {
  if (!cloud || !isDesktop || !labEnabled || !device || device.deviceId === currentDeviceId)
    return undefined;
  if (canHostStream(device)) return 'stream';
  // Same conditions as streaming, but the PC reports remote control off instead.
  const reachable =
    device.scope === 'personal' &&
    device.online &&
    (device.channels ?? []).some((channel) => getChannelKind(channel.channel) === 'desktop');
  if (!reachable) return undefined;
  const remoteControl = device.metadata?.[DEVICE_REMOTE_CONTROL_METADATA_KEY];
  if (remoteControl === 'off') return 'turnOn';
  if (remoteControl === 'otherUser') return 'otherUser';
  return undefined;
};

export const isRemoteViewAvailable = (input: RemoteViewInput): boolean =>
  remoteViewMode(input) === 'stream';
