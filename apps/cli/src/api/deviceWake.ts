import { isManagedCloudDevice, type ManagedDevicePhase } from '@lobechat/types';

import { getPersonalTrpcClient, type TrpcClient } from './client';
import { resolveWorkspaceId } from './workspace';

/** The fields of a `device.listDevices` row that decide whether and how it is woken. */
export interface WakeableDeviceRow {
  deviceId: string;
  identitySource?: string | null;
  managedPhase?: ManagedDevicePhase;
  online?: boolean;
  scope?: string;
}

/** Phases from which the provider cannot bring a cloud device online. */
const UNWAKEABLE_PHASES: readonly ManagedDevicePhase[] = ['deleting', 'failed'];

/**
 * The codes `device.wakeManagedDevice` answers when the user can act on the
 * refusal (`MANAGED_DEVICE_WAKE_REFUSAL_MESSAGES` on the server).
 */
const REFUSAL_MESSAGES: Record<string, string> = {
  MANAGED_DEVICE_FUNDS_EXHAUSTED:
    'No cloud machine runtime left. Upgrade your plan or add balance to wake this machine.',
  MANAGED_DEVICE_QUOTA_EXCEEDED:
    'Your plan runs no more cloud machines at once. Let another machine sleep first.',
};

/**
 * Ask the provider to start a sleeping cloud device. Resolves once the wake is
 * accepted; the device comes online some time later.
 *
 * `workspaceRef` is the workspace context `client` was made for: a personal
 * row listed under a workspace context is only accepted without the workspace
 * header, so the write is routed by the row's scope.
 *
 * @throws with a message fit for the user when the device cannot be woken
 */
export const requestDeviceWake = async (
  client: TrpcClient,
  row: WakeableDeviceRow,
  workspaceRef?: string,
): Promise<void> => {
  const { deviceId } = row;

  if (!isManagedCloudDevice(row)) {
    throw new Error(
      `"${deviceId}" is not a cloud device, so it cannot be woken remotely. Open the LobeHub desktop app or run 'lh connect' on that machine.`,
    );
  }
  if (row.managedPhase && UNWAKEABLE_PHASES.includes(row.managedPhase)) {
    throw new Error(`Cloud device "${deviceId}" is ${row.managedPhase} and cannot be woken.`);
  }

  const wakeClient =
    row.scope !== 'workspace' && resolveWorkspaceId(workspaceRef)
      ? await getPersonalTrpcClient()
      : client;

  try {
    await wakeClient.device.wakeManagedDevice.mutate({ deviceId });
  } catch (error) {
    const message = (error as Error).message;
    throw new Error(REFUSAL_MESSAGES[message] ?? `Could not wake "${deviceId}": ${message}`, {
      cause: error,
    });
  }
};
