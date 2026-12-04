import { isManagedCloudDevice } from '@lobechat/types';

import type { ManagedDeviceWakeRefusal } from '@/features/ChatInput/ControlBar/reconnectDevice';
import type { DeviceWakeStatus } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';

export type LocalFileUnavailableReason =
  | 'checking'
  | 'cloud-sleeping'
  | 'cloud-wake-failed'
  | 'cloud-wake-refused-funds'
  | 'cloud-wake-refused-quota'
  | 'cloud-wake-slow'
  | 'cloud-waking'
  | 'device-offline'
  | 'error'
  | 'sandbox-unavailable';

export interface ResolveLocalFileUnavailableParams {
  device?: {
    identitySource?: string | null;
    online: boolean;
  };
  deviceConfirmed: boolean;
  deviceId?: string;
  sandboxTopicId?: string;
  wake: {
    refusal?: ManagedDeviceWakeRefusal;
    sleeping?: boolean;
    status: DeviceWakeStatus;
  };
}

/**
 * Why a local/remote file preview has no content to display yet, separating a
 * sleeping or waking managed cloud machine from an offline personal machine or
 * an actual file read failure.
 */
export const resolveLocalFileUnavailableReason = ({
  device,
  deviceConfirmed,
  deviceId,
  sandboxTopicId,
  wake,
}: ResolveLocalFileUnavailableParams): LocalFileUnavailableReason => {
  if (sandboxTopicId) return 'sandbox-unavailable';
  if (!deviceId) return 'error';

  if (wake.status === 'checking') return 'checking';
  if (wake.status === 'waking') return 'cloud-waking';
  if (wake.sleeping) return 'cloud-sleeping';
  if (wake.status === 'starting') return 'cloud-wake-slow';
  if (wake.status === 'failed') {
    if (wake.refusal === 'funds') return 'cloud-wake-refused-funds';
    if (wake.refusal === 'quota') return 'cloud-wake-refused-quota';
    return 'cloud-wake-failed';
  }

  if (deviceConfirmed && device && !device.online && !isManagedCloudDevice(device)) {
    return 'device-offline';
  }

  return 'error';
};
