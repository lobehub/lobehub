import type { LobeChatDatabase } from '@lobechat/database';

import { DeviceModel } from '@/database/models/device';
import type { ManagedDevicePrincipal } from '@/libs/trpc/utils/internalJwt';

import type { WorktreeCleanupDeps, WorktreeCleanupSummary } from './index';
import { WorktreeCleanupService } from './index';

/**
 * Run the worktree cleanups that waited for a managed cloud device while it
 * was offline. A managed device cannot call `device.drainWorktreeCleanups`:
 * its token is refused by every lambda procedure. It presents that token to
 * `POST /api/device/managed/drain-worktree-cleanups` instead, and only its own
 * device is drained: the device id and scope come from the verified token,
 * never from the request.
 *
 * Resolves to `undefined` when the token names no managed device in its scope
 * (the device was removed while its token was still valid).
 */
export const drainManagedDeviceWorktreeCleanups = async (
  db: LobeChatDatabase,
  principal: ManagedDevicePrincipal,
  deps?: WorktreeCleanupDeps,
): Promise<WorktreeCleanupSummary | undefined> => {
  const { deviceId, sub, workspaceId } = principal;
  // `sub` is the user for a personal device and the workspace for a workspace one.
  const device = await new DeviceModel(db, sub, workspaceId).findManagedDevice(deviceId);
  if (!device) return;

  // A workspace device's cleanups belong to the workspace; its enroller acts for it.
  return new WorktreeCleanupService(db, device.userId, workspaceId, deps).runPendingForDevice(
    deviceId,
  );
};
