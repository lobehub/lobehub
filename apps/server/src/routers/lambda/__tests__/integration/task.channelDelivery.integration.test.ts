// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskModel } from '@/database/models/task';

import { taskRouter } from '../../task';
import { cleanupTestUser, createTestAgent, createTestContext, createTestUser } from './setup';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
}));

/**
 * Without collaboration channels (the slot defaults), every write that can set a task's Channel
 * delivery is refused as a bad request and stores nothing; clearing it still works.
 */
describe('Task Router Channel delivery without channels', () => {
  let serverDB: LobeChatDatabase;
  let userId: string;
  let agentId: string;
  let caller: ReturnType<typeof taskRouter.createCaller>;
  const channelId = 'chn_abcdefghijkl';

  beforeEach(async () => {
    serverDB = await getTestDB();
    testDB = serverDB;
    userId = await createTestUser(serverDB);
    agentId = await createTestAgent(serverDB, userId);
    caller = taskRouter.createCaller(createTestContext(userId));
  });

  afterEach(async () => {
    await cleanupTestUser(serverDB, userId);
  });

  const storedConfig = async (id: string) =>
    (await new TaskModel(serverDB, userId).findById(id))?.config as Record<string, unknown>;

  it('refuses a delivery through config or configPatch', async () => {
    const created = await caller.create({ assigneeAgentId: agentId, instruction: 'Report' });
    const id = created.data.id;

    await expect(caller.update({ config: { delivery: { channelId } }, id })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await expect(
      caller.update({ configPatch: { delivery: { channelId } }, id }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await storedConfig(id)).not.toHaveProperty('delivery');
  });

  it('refuses a delivery check and still describes clearing it', async () => {
    const created = await caller.create({ assigneeAgentId: agentId, instruction: 'Report' });
    const id = created.data.id;

    await expect(
      caller.checkChannelDelivery({ delivery: { channelId }, id }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await caller.checkChannelDelivery({ delivery: null, id })).toEqual({
      delivery: null,
      description: 'Channel delivery cleared',
    });
    expect(await storedConfig(id)).not.toHaveProperty('delivery');
  });
});
