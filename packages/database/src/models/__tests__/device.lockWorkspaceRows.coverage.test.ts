// @vitest-environment node
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { devices, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DeviceModel } from '../device';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'devlock-cov-user';
const workspaceId = 'devlock-cov-ws';
const deviceId = 'devlock-cov-device';

const cleanup = async () => {
  // Devices and the workspace cascade from the owning user.
  await serverDB.delete(users).where(inArray(users.id, [userId]));
};

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values({ id: userId });
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'devlock ws', primaryOwnerId: userId, slug: workspaceId });
});

afterEach(cleanup);

describe('DeviceModel.lockWorkspaceDeviceRows', () => {
  it('locks nothing without a current workspace, even when the device is enrolled in one', async () => {
    // The same machine has a personal row and a workspace row.
    await new DeviceModel(serverDB, userId).register({ deviceId, identitySource: 'machine-id' });
    const workspaceRow = await new DeviceModel(
      serverDB,
      userId,
      workspaceId,
    ).registerWorkspaceDevice({ deviceId, identitySource: 'machine-id', workspaceId });

    const locked = await serverDB.transaction(async (tx) => {
      const txDb = tx as unknown as LobeChatDatabase;
      return {
        personal: await new DeviceModel(txDb, userId).lockWorkspaceDeviceRows(deviceId),
        workspace: await new DeviceModel(txDb, userId, workspaceId).lockWorkspaceDeviceRows(
          deviceId,
        ),
      };
    });

    expect(locked.personal).toEqual([]);
    expect(locked.workspace).toEqual([workspaceRow!.id]);

    // Both rows are still there: locking removes nothing.
    const personalRows = await serverDB
      .select({ id: devices.id })
      .from(devices)
      .where(
        and(
          eq(devices.userId, userId),
          eq(devices.deviceId, deviceId),
          isNull(devices.workspaceId),
        ),
      );
    expect(personalRows).toHaveLength(1);
    expect(personalRows[0].id).not.toBe(workspaceRow!.id);
  });
});
