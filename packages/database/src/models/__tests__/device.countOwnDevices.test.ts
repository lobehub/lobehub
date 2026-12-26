// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { devices, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DeviceModel } from '../device';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'own-device-count-user';
const otherUserId = 'own-device-count-other';
const wsId = 'own-device-count-ws';

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(users).where(eq(users.id, otherUserId));
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB
    .insert(workspaces)
    .values({ id: wsId, name: 'WS', primaryOwnerId: userId, slug: 'own-device-count-ws' });
});

afterEach(async () => {
  await serverDB.delete(devices).where(eq(devices.userId, userId));
  await serverDB.delete(devices).where(eq(devices.userId, otherUserId));
  await serverDB.delete(workspaces).where(eq(workspaces.id, wsId));
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(users).where(eq(users.id, otherUserId));
});

describe('DeviceModel.countOwnDevices', () => {
  it('counts only the caller’s personal own devices', async () => {
    await serverDB.insert(devices).values([
      { deviceId: 'laptop', identitySource: 'machine-id', userId },
      { deviceId: 'desktop', identitySource: 'fallback', userId },
      { deviceId: 'cloud', identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, userId },
      { deviceId: 'ws-box', identitySource: 'machine-id', userId, workspaceId: wsId },
      { deviceId: 'theirs', identitySource: 'machine-id', userId: otherUserId },
    ]);
    const model = new DeviceModel(serverDB, userId);

    await expect(model.countOwnDevices('new')).resolves.toEqual({ count: 2, registered: false });
    await expect(model.countOwnDevices('laptop')).resolves.toEqual({
      count: 2,
      registered: true,
    });
  });

  it('counts only public own devices in a workspace pool and excludes private ones', async () => {
    await serverDB.insert(devices).values([
      {
        deviceId: 'a',
        identitySource: 'machine-id',
        userId,
        visibility: 'public',
        workspaceId: wsId,
      },
      {
        deviceId: 'b',
        identitySource: 'machine-id',
        userId: otherUserId,
        visibility: 'private',
        workspaceId: wsId,
      },
      {
        deviceId: 'c',
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        userId,
        visibility: 'public',
        workspaceId: wsId,
      },
      { deviceId: 'personal', identitySource: 'machine-id', userId },
    ]);
    const model = new DeviceModel(serverDB, userId, wsId);

    // Public own device already holds a counted slot.
    await expect(model.countOwnDevices('a', wsId)).resolves.toEqual({
      count: 1,
      registered: true,
    });
    // Private workspace device does not count and is not registered in the public pool.
    await expect(model.countOwnDevices('b', wsId)).resolves.toEqual({
      count: 1,
      registered: false,
    });
    await expect(model.countOwnDevices('personal', wsId)).resolves.toEqual({
      count: 1,
      registered: false,
    });
  });

  it('reads an empty pool as zero devices', async () => {
    await expect(new DeviceModel(serverDB, userId).countOwnDevices('x')).resolves.toEqual({
      count: 0,
      registered: false,
    });
  });
});
