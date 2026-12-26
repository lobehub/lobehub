import type { LobeChatDatabase } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { sql } from 'drizzle-orm';

import { getOwnDeviceLimit } from '@/business/server/ownDeviceLimit';
import { DeviceModel } from '@/database/models/device';

/** `cause.data.code` of a registration refused because the pool is full. */
export const OWN_DEVICE_LIMIT_REACHED = 'OwnDeviceLimitReached';

interface OwnDeviceScope {
  userId: string;
  /** Set for a workspace's pool; absent for the user's personal devices. */
  workspaceId?: string;
}

const assertRoom = async (
  model: DeviceModel,
  deviceId: string,
  scope: OwnDeviceScope,
  limit: number,
): Promise<void> => {
  const { count, registered } = await model.countOwnDevices(deviceId, scope.workspaceId);
  if (registered || count < limit) return;

  const pool = scope.workspaceId ? 'workspace' : 'personal';
  throw new TRPCError({
    cause: { data: { code: OWN_DEVICE_LIMIT_REACHED, count, limit, scope: pool } },
    code: 'FORBIDDEN',
    message: scope.workspaceId
      ? `This workspace already has ${count} of the ${limit} shared public devices its plan allows. Make a device private, remove one, or upgrade the workspace plan to add another.`
      : `You already have ${count} of the ${limit} devices your plan allows. Remove a device or upgrade your plan to add another.`,
  });
};

/**
 * Refuse a NEW own device once its pool holds as many as the plan allows:
 * the caller's personal devices, or the workspace's when `workspaceId` is set.
 * Re-registering a device already in the pool always passes, and devices
 * registered before a limit was lowered stay; only new ones are refused.
 * Managed cloud devices never count.
 *
 * A read-only check: use it to fail fast before slow work (the share flow's
 * gateway round trip), then write through {@link withOwnDeviceSlot}.
 *
 * Throws FORBIDDEN with `cause.data` `{ code, count, limit, scope }` so a
 * client can say how many devices the plan allows.
 */
export const assertOwnDeviceSlot = async (
  model: DeviceModel,
  deviceId: string,
  scope: OwnDeviceScope,
): Promise<void> => {
  const limit = await getOwnDeviceLimit(scope);
  if (limit !== null) await assertRoom(model, deviceId, scope, limit);
};

/**
 * Run a registration `write` only when its pool has room (see
 * {@link assertOwnDeviceSlot}). With a limit, the count and the write share one
 * transaction holding a lock on the pool, so two machines registering at once
 * cannot both take the last slot. `write` gets a model bound to that
 * transaction and must do its writes through it.
 */
export const withOwnDeviceSlot = async <T>(
  db: LobeChatDatabase,
  deviceId: string,
  scope: OwnDeviceScope,
  write: (model: DeviceModel) => Promise<T>,
): Promise<T> => {
  const limit = await getOwnDeviceLimit(scope);
  if (limit === null) return write(new DeviceModel(db, scope.userId, scope.workspaceId));

  const poolKey = scope.workspaceId
    ? `ownDevices:workspace:${scope.workspaceId}`
    : `ownDevices:user:${scope.userId}`;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${poolKey}))`);
    const model = new DeviceModel(tx as LobeChatDatabase, scope.userId, scope.workspaceId);
    await assertRoom(model, deviceId, scope, limit);
    return write(model);
  });
};

/** Own devices in the caller's pool against its plan limit; `limit: null` = no limit. */
export interface OwnDeviceQuota {
  count: number;
  limit: number | null;
}

/**
 * The caller's own-device pool for the device page: the personal pool, or the
 * workspace's when `workspaceId` is set. Without a limit the pool is not
 * counted, since nothing shows it.
 */
export const readOwnDeviceQuota = async (
  model: DeviceModel,
  scope: OwnDeviceScope,
): Promise<OwnDeviceQuota> => {
  const limit = await getOwnDeviceLimit(scope);
  if (limit === null) return { count: 0, limit: null };
  const { count } = await model.countOwnDevices('', scope.workspaceId);
  return { count, limit };
};
