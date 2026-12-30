// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { agents, topics, workspaces } from '@lobechat/database/schemas';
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
 * Workspace ownership matches every member's topics, so a topic id alone must
 * not hand one member another member's private-agent conversation.
 */
describe('topic.getTopicDetail workspace view access', () => {
  let ownerId: string;
  let memberId: string;
  let workspaceId: string;

  beforeEach(async () => {
    testDB = await getTestDB();
    ownerId = await createTestUser(testDB);
    memberId = await createTestUser(testDB);
    workspaceId = `ws-detail-${ownerId}`;
    await testDB
      .insert(workspaces)
      .values({ id: workspaceId, name: workspaceId, primaryOwnerId: ownerId, slug: workspaceId });
    await testDB.insert(agents).values({
      id: `agt-private-${ownerId}`,
      userId: ownerId,
      visibility: 'private',
      workspaceId,
    });
  });

  afterEach(async () => {
    await testDB.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await cleanupTestUser(testDB, ownerId);
    await cleanupTestUser(testDB, memberId);
  });

  const insertTopic = async (values: Partial<typeof topics.$inferInsert>) => {
    const [topic] = await testDB
      .insert(topics)
      .values({ title: 'secret plan', userId: ownerId, workspaceId, ...values })
      .returning();
    return topic;
  };

  it("returns null for a topic under another member's private agent", async () => {
    const topic = await insertTopic({ agentId: `agt-private-${ownerId}` });
    const member = topicRouter.createCaller({ userId: memberId, workspaceId } as any);

    await expect(member.getTopicDetail({ id: topic.id })).resolves.toBeNull();
  });

  it("returns null for another member's private topic", async () => {
    const topic = await insertTopic({ visibility: 'private' });
    const member = topicRouter.createCaller({ userId: memberId, workspaceId } as any);

    await expect(member.getTopicDetail({ id: topic.id })).resolves.toBeNull();
  });

  it('returns a public topic even under a private agent', async () => {
    const topic = await insertTopic({ agentId: `agt-private-${ownerId}`, visibility: 'public' });
    const member = topicRouter.createCaller({ userId: memberId, workspaceId } as any);

    await expect(member.getTopicDetail({ id: topic.id })).resolves.toMatchObject({
      id: topic.id,
      title: 'secret plan',
    });
  });

  it('keeps returning personal topics in personal mode', async () => {
    const [topic] = await testDB
      .insert(topics)
      .values({ title: 'mine', userId: memberId })
      .returning();
    const member = topicRouter.createCaller({ userId: memberId } as any);

    await expect(member.getTopicDetail({ id: topic.id })).resolves.toMatchObject({
      id: topic.id,
    });
  });
});
