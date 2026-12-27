// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { topics } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cleanupTestUser, createTestUser } from '../__tests__/integration/setup';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

const { topicRouter } = await import('./index');

/**
 * A run's status writes (`running` after an approval, `waitingForHuman` on a
 * card) carry its operation id. One that lands after the server settled that
 * run must not put the finished topic back to spinning.
 */
describe('topic.updateTopic run-status guard', () => {
  let userId: string;

  beforeEach(async () => {
    testDB = await getTestDB();
    userId = await createTestUser(testDB);
  });

  afterEach(async () => {
    await cleanupTestUser(testDB, userId);
  });

  const readStatus = async (id: string) =>
    (await testDB.query.topics.findFirst({ where: eq(topics.id, id) }))?.status;

  it('drops a run-status write once that run settled the topic', async () => {
    const [topic] = await testDB
      .insert(topics)
      .values({
        metadata: { lastSettledOperationId: 'op-1' },
        status: 'unread',
        title: 't',
        userId,
      })
      .returning();
    const caller = topicRouter.createCaller({ userId } as any);

    await caller.updateTopic({
      id: topic.id,
      runOperationId: 'op-1',
      value: { status: 'running' },
    });
    expect(await readStatus(topic.id)).toBe('unread');

    await caller.updateTopic({
      id: topic.id,
      runOperationId: 'op-2',
      value: { status: 'running' },
    });
    expect(await readStatus(topic.id)).toBe('running');
  });
});
