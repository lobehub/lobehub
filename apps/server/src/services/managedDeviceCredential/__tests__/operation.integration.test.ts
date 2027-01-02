// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { agentOperations, topics, users } from '@/database/schemas';

import { findCredentialRun } from '../operation';

const db = await getTestDB();
const userId = 'credential-run-user';

beforeEach(async () => {
  await db.insert(users).values([{ id: userId }, { id: 'credential-run-visitor' }]);
  await db.insert(topics).values([
    { id: 'credential-topic', userId },
    { id: 'credential-visitor', senderId: 'credential-run-visitor', userId },
  ]);
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users);
});

const start = async (operationId: string, topicId?: string) => {
  await new AgentOperationModel(db, userId).recordStart({ operationId, topicId });
  return findCredentialRun(db, userId, undefined, operationId);
};

describe('findCredentialRun', () => {
  it('finds a run of the previous engine without a topic', async () => {
    await db
      .insert(agentOperations)
      .values({ id: 'op-topicless', status: 'running', topicId: null, userId });

    expect(await findCredentialRun(db, userId, undefined, 'op-topicless')).toMatchObject({
      status: 'running',
      userId,
    });
  });

  it.each([
    ['a trashed', { isDeleted: true }],
    ['a Channel', { trigger: 'channel' }],
  ])('finds a run of the previous engine in %s topic', async (_, patch) => {
    await db.update(topics).set(patch).where(eq(topics.id, 'credential-topic'));

    expect(await start('op-run', 'credential-topic')).toMatchObject({
      topicId: 'credential-topic',
    });
  });

  it('never finds the run of a share visitor', async () => {
    expect(await start('op-visitor', 'credential-visitor')).toBeFalsy();
  });

  it('refuses a turn of the Go engine whose topic is in the recycle bin', async () => {
    await db.insert(agentOperations).values({
      id: 'op_1798459200000_agt_a_tpc_run_go_0123456789abcdef',
      status: 'running',
      topicId: 'credential-topic',
      userId,
    });
    expect(
      await findCredentialRun(
        db,
        userId,
        undefined,
        'op_1798459200000_agt_a_tpc_run_go_0123456789abcdef',
      ),
    ).toBeDefined();

    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, 'credential-topic'));
    expect(
      await findCredentialRun(
        db,
        userId,
        undefined,
        'op_1798459200000_agt_a_tpc_run_go_0123456789abcdef',
      ),
    ).toBeUndefined();
  });
});
