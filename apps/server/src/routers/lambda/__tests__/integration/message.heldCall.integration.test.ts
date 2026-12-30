// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, messagePlugins, messages, topics, workspaces } from '@/database/schemas';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { assertUnheld } from '../../_helpers/legacyTurnGuard';
import { messageRouter } from '../../message';
import { cleanupTestUser, createTestContext, createTestUser } from './setup';

const db = await getTestDB();
vi.mock('@/server/services/file', () => ({ FileService: vi.fn() }));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => db) }));

const turnId = 'op_1798459200000_agt_a_tpc_b_go_0123456789abcdef0123456789abcdef';
const id = 'held-call';
const asked = { batchId: 'b', operationId: turnId, status: 'pending' as const };
let userId: string;

useGoDeployment();
beforeEach(async () => {
  userId = await createTestUser(db);
  await db.insert(topics).values({ id: 'held-topic', userId });
  await db.insert(messages).values({ id, role: 'tool', topicId: 'held-topic', userId });
  await db.insert(messagePlugins).values({ id, intervention: asked, toolCallId: 'call', userId });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await cleanupTestUser(db, userId);
});

const run = (status: string, operationId = turnId) =>
  db.insert(agentOperations).values({ id: operationId, status, userId } as never);
const decide = (value: object = { intervention: { status: 'approved' } }) =>
  messageRouter.createCaller(createTestContext(userId)).updateMessagePlugin({ id, value });
const stored = async () =>
  (await db.select().from(messagePlugins).where(eq(messagePlugins.id, id)))[0];

describe('a tool call decided by a client that runs its rounds itself', () => {
  it('keeps waiting for the Go engine, which would not learn of it', async () => {
    await run('waiting_for_human');
    for (const status of ['approved', 'rejected', 'aborted'])
      await expect(decide({ intervention: { status } })).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
        message: expect.stringContaining('has not finished'),
      });
    expect((await stored()).intervention).toEqual(asked);
    await decide({ apiName: 'renamed' });
    expect(await stored()).toMatchObject({ apiName: 'renamed', intervention: asked });
  });

  it('is decided there once the turn is over, or when it is one of the previous engine', async () => {
    await run('interrupted');
    await decide();
    expect((await stored()).intervention).toMatchObject({ status: 'approved' });

    const operationId = 'op_legacy';
    await run('waiting_for_human', operationId);
    await db.update(messagePlugins).set({ intervention: { ...asked, operationId } });
    await decide();
    expect((await stored()).intervention).toMatchObject({ status: 'approved' });
  });

  it('keeps waiting for a turn that somebody else of the workspace started', async () => {
    const workspaceId = 'held-workspace';
    const member = await createTestUser(db);
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'w', primaryOwnerId: userId, slug: workspaceId });
    try {
      await run('waiting_for_human');
      for (const table of [topics, messages, messagePlugins, agentOperations])
        await db.update(table).set({ workspaceId }).where(eq(table.userId, userId));
      await expect(assertUnheld({ db, userId: member, workspaceId }, id)).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
      });
    } finally {
      await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
      await cleanupTestUser(db, member);
    }
  });
});
