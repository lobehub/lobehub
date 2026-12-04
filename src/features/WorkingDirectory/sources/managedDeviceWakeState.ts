import { isManagedCloudDevice } from '@lobechat/types';

import type { ManagedDeviceWakeRefusal } from '@/features/ChatInput/ControlBar/reconnectDevice';

import type { DeviceWakeStatus } from './useManagedDeviceWake';

/**
 * Why a device-backed surface (file tree, file preview) has nothing live to
 * show: the managed cloud machine is asleep, being woken, refused a wake, slow
 * to start, or an ordinary personal device is offline.
 */
export type ManagedDeviceWakeStateKind =
  | 'cloud-sleeping'
  | 'cloud-wake-failed'
  | 'cloud-wake-refused-funds'
  | 'cloud-wake-refused-quota'
  | 'cloud-wake-slow'
  | 'cloud-waking'
  | 'device-offline';

export interface ManagedDeviceWakeStateInput {
  device?: {
    identitySource?: string | null;
    online: boolean;
  };
  deviceConfirmed: boolean;
  wake: {
    refusal?: ManagedDeviceWakeRefusal;
    sleeping?: boolean;
    status: DeviceWakeStatus;
  };
}

/**
 * Cloud-machine sleep/wake states outrank a generic read failure so a suspended
 * machine never masquerades as a broken directory or file read. `undefined`
 * means the device is not the reason: the caller falls back to its own states.
 */
export const resolveManagedDeviceWakeState = ({
  device,
  deviceConfirmed,
  wake,
}: ManagedDeviceWakeStateInput): ManagedDeviceWakeStateKind | undefined => {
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
  return undefined;
};

const WAKE_STATE_KINDS: ReadonlySet<string> = new Set<ManagedDeviceWakeStateKind>([
  'cloud-sleeping',
  'cloud-wake-failed',
  'cloud-wake-refused-funds',
  'cloud-wake-refused-quota',
  'cloud-wake-slow',
  'cloud-waking',
  'device-offline',
]);

export const isManagedDeviceWakeStateKind = (
  kind: string | null | undefined,
): kind is ManagedDeviceWakeStateKind => !!kind && WAKE_STATE_KINDS.has(kind);
