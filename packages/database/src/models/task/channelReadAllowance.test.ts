// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { TaskModel } from './index';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'task-channel-read-allowance-user';
const otherUserId = 'task-channel-read-allowance-other';
const model = new TaskModel(serverDB, userId);

const allowance = {
  agentId: 'agt_ops',
  allowedAt: '2026-12-20T09:00:00.000Z',
  allowedBy: userId,
  contentHash: 'hash',
};

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));
});

describe('TaskModel Channel read allowance', () => {
  it('is written only by its own writer, never by a create or an update', async () => {
    const task = await model.create({ channelReadAllowance: allowance, instruction: 'x' } as any);
    expect(task.channelReadAllowance).toBeNull();

    await model.update(task.id, { channelReadAllowance: allowance, name: 'renamed' } as any);
    expect((await model.findById(task.id))?.channelReadAllowance).toBeNull();

    await model.setChannelReadAllowance(task.id, allowance);
    expect((await model.findById(task.id))?.channelReadAllowance).toEqual(allowance);

    // A later ordinary update leaves it as it is.
    await model.update(task.id, { channelReadAllowance: null, name: 'again' } as any);
    expect((await model.findById(task.id))?.channelReadAllowance).toEqual(allowance);

    await model.setChannelReadAllowance(task.id, null);
    expect((await model.findById(task.id))?.channelReadAllowance).toBeNull();
  });

  it("never writes another user's Task", async () => {
    const task = await model.create({ instruction: 'x' });
    expect(
      await new TaskModel(serverDB, otherUserId).setChannelReadAllowance(task.id, allowance),
    ).toBeNull();
    expect((await model.findById(task.id))?.channelReadAllowance).toBeNull();
  });
});
