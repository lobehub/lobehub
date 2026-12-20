// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { TaskModel } from './index';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'task-credential-allowance-user';
const otherUserId = 'task-credential-allowance-other';
const model = new TaskModel(serverDB, userId);

const allowance = {
  agentId: 'agt_ops',
  allowedAt: '2026-12-20T09:00:00.000Z',
  allowedBy: userId,
  instructionHash: 'hash',
  keys: ['DC_CLI_TOKEN'],
};

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));
});

describe('TaskModel credential allowance', () => {
  it('is written only by its own writer, never by a create or an update', async () => {
    const task = await model.create({ credentialAllowance: allowance, instruction: 'x' } as any);
    expect(task.credentialAllowance).toBeNull();

    await model.update(task.id, { credentialAllowance: allowance, name: 'renamed' } as any);
    expect((await model.findById(task.id))?.credentialAllowance).toBeNull();

    await model.setCredentialAllowance(task.id, allowance);
    expect((await model.findById(task.id))?.credentialAllowance).toEqual(allowance);

    // A later ordinary update leaves it as it is.
    await model.update(task.id, { credentialAllowance: null, name: 'again' } as any);
    expect((await model.findById(task.id))?.credentialAllowance).toEqual(allowance);

    await model.setCredentialAllowance(task.id, null);
    expect((await model.findById(task.id))?.credentialAllowance).toBeNull();
  });

  it("never writes another user's Task", async () => {
    const task = await model.create({ instruction: 'x' });
    expect(
      await new TaskModel(serverDB, otherUserId).setCredentialAllowance(task.id, allowance),
    ).toBeNull();
    expect((await model.findById(task.id))?.credentialAllowance).toBeNull();
  });
});
