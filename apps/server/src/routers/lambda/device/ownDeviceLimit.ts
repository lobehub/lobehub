import { TRPCError } from '@trpc/server';

import { getOwnDeviceLimit } from '@/business/server/ownDeviceLimit';
import type { DeviceModel } from '@/database/models/device';

/** `cause.data.code` of a registration refused because the pool is full. */
export const OWN_DEVICE_LIMIT_REACHED = 'OwnDeviceLimitReached';

/**
 * Refuse a NEW own device once its pool holds as many as the plan allows:
 * the caller's personal devices, or the workspace's when `workspaceId` is set.
 * Re-registering a device already in the pool always passes, and devices
 * registered before a limit was lowered stay; only new ones are refused.
 * Managed cloud devices never count.
 *
 * Throws FORBIDDEN with `cause.data` `{ code, count, limit, scope }` so a
 * client can say how many devices the plan allows.
 */
export const assertOwnDeviceSlot = async (
  model: DeviceModel,
  deviceId: string,
  scope: { userId: string; workspaceId?: string },
): Promise<void> => {
  const limit = await getOwnDeviceLimit(scope);
  if (limit === null) return;

  const { count, registered } = await model.countOwnDevices(deviceId, scope.workspaceId);
  if (registered || count < limit) return;

  const pool = scope.workspaceId ? 'workspace' : 'personal';
  throw new TRPCError({
    cause: { data: { code: OWN_DEVICE_LIMIT_REACHED, count, limit, scope: pool } },
    code: 'FORBIDDEN',
    message: scope.workspaceId
      ? `This workspace already has ${count} of the ${limit} devices its plan allows. Remove a device or upgrade the workspace plan to add another.`
      : `You already have ${count} of the ${limit} devices your plan allows. Remove a device or upgrade your plan to add another.`,
  });
};
