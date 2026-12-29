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

describe('topic.updateTopicMetadata moving a topic to the Go engine', () => {
  let ownerId: string;
  let strangerId: string;

  beforeEach(async () => {
    testDB = await getTestDB();
    ownerId = await createTestUser(testDB);
    strangerId = await createTestUser(testDB);
  });
  afterEach(async () => {
    await cleanupTestUser(testDB, strangerId);
    await cleanupTestUser(testDB, ownerId);
  });

  const seedTopic = async (scope: { senderId?: string; workspaceId?: string } = {}) => {
    const { senderId, workspaceId } = scope;
    const [agent] = await testDB
      .insert(agents)
      .values({ userId: ownerId, workspaceId })
      .returning();
    const [topic] = await testDB
      .insert(topics)
      .values({ agentId: agent.id, senderId, userId: ownerId, workspaceId })
      .returning();
    return topic.id;
  };
  const metadataOf = async (id: string) =>
    (await testDB.select().from(topics).where(eq(topics.id, id)))[0].metadata;
  const upgrade = (userId: string, id: string) =>
    topicRouter
      .createCaller({ userId } as never)
      .updateTopicMetadata({ id, metadata: { harness: 'go-v1' } });

  it('records the owner who moved it', async () => {
    const id = await seedTopic();
    await upgrade(ownerId, id);
    // What ran the last round stays until the next one begins.
    expect(await metadataOf(id)).toEqual({
      harnessUpgrade: { at: expect.any(String), by: ownerId, source: 'user', to: 'go-v1' },
    });
  });

  // Knowing the id of a topic is not enough.
  it('leaves the topic of somebody else alone', async () => {
    const id = await seedTopic();
    await expect(upgrade(strangerId, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await metadataOf(id)).toBeNull();
  });

  it('leaves the topic of a workspace the caller is not working in alone', async () => {
    const [{ id: workspaceId }] = await testDB
      .insert(workspaces)
      .values({ name: 'Team', primaryOwnerId: ownerId, slug: `ws-harness-${ownerId}` })
      .returning();
    const id = await seedTopic({ workspaceId });
    await expect(upgrade(strangerId, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await metadataOf(id)).toBeNull();
  });
});
