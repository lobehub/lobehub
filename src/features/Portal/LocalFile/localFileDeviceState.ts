import {
  type ManagedDeviceWakeStateInput,
  type ManagedDeviceWakeStateKind,
  resolveManagedDeviceWakeState,
} from '@/features/WorkingDirectory/sources/managedDeviceWakeState';

export type LocalFileUnavailableReason =
  ManagedDeviceWakeStateKind | 'checking' | 'error' | 'sandbox-unavailable';

export interface ResolveLocalFileUnavailableParams extends ManagedDeviceWakeStateInput {
  deviceId?: string;
  sandboxTopicId?: string;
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

  return resolveManagedDeviceWakeState({ device, deviceConfirmed, wake }) ?? 'error';
};
