// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { taskRouter } from '../../task';
import { cleanupTestUser, createTestContext, createTestUser } from './setup';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
}));

describe('Task Router automation on create', () => {
  let serverDB: LobeChatDatabase;
  let userId: string;
  let caller: ReturnType<typeof taskRouter.createCaller>;

  beforeEach(async () => {
    serverDB = await getTestDB();
    testDB = serverDB;
    userId = await createTestUser(serverDB);
    caller = taskRouter.createCaller(createTestContext(userId));
  });

  afterEach(async () => {
    await cleanupTestUser(serverDB, userId);
  });

  it('stores the interval a heartbeat task is created with', async () => {
    const created = await caller.create({
      automationMode: 'heartbeat',
      heartbeatInterval: 28_800,
      instruction: 'Patrol every 8 hours',
    });

    expect(created.data.automationMode).toBe('heartbeat');
    expect(created.data.heartbeatInterval).toBe(28_800);
  });

  it('applies the same 10-minute heartbeat floor as update', async () => {
    await expect(
      caller.create({
        automationMode: 'heartbeat',
        heartbeatInterval: 60,
        instruction: 'Too frequent',
      }),
    ).rejects.toThrow(/at least 600 seconds/);
  });

  it('stores a device pin passed in config, read back as the execution selection', async () => {
    const created = await caller.create({
      config: { execution: { boundDeviceId: 'dev_1' } },
      instruction: 'Pinned run',
    });

    expect((created.data.config as Record<string, any>).execution).toEqual({
      boundDeviceId: 'dev_1',
    });

    await caller.update({
      configPatch: { execution: { boundDeviceId: null } },
      id: created.data.id,
    });
    const detail = await caller.detail({ id: created.data.id });
    expect(
      (detail.data.config as Record<string, any>)?.execution?.boundDeviceId ?? null,
    ).toBeNull();
  });
});
