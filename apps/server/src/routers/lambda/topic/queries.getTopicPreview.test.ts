// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { agents, messages, topics, workspaceMembers, workspaces } from '@lobechat/database/schemas';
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

describe('topic.getTopicPreview', () => {
  let ownerId: string;
  let memberId: string;
  let workspaceId: string;

  beforeEach(async () => {
    testDB = await getTestDB();
    ownerId = await createTestUser(testDB);
    memberId = await createTestUser(testDB);
    workspaceId = `ws-preview-${ownerId}`;
    await testDB
      .insert(workspaces)
      .values({ id: workspaceId, name: workspaceId, primaryOwnerId: ownerId, slug: workspaceId });
    await testDB.insert(workspaceMembers).values([
      { role: 'owner', userId: ownerId, workspaceId },
      { role: 'member', userId: memberId, workspaceId },
    ]);
    await testDB.insert(agents).values([
      {
        id: `agt-private-${ownerId}`,
        userId: ownerId,
        visibility: 'private',
        workspaceId,
      },
      {
        id: `agt-public-${ownerId}`,
        userId: ownerId,
        visibility: 'public',
        workspaceId,
      },
    ]);
  });

  afterEach(async () => {
    await testDB.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await cleanupTestUser(testDB, ownerId);
    await cleanupTestUser(testDB, memberId);
  });

  const seedTopicWithMessages = async (
    topicValues: Partial<typeof topics.$inferInsert>,
    rows: Array<{ content: string; id: string; role: string; seconds: number }>,
  ) => {
    const [topic] = await testDB
      .insert(topics)
      .values({ title: 'Preview topic', userId: ownerId, workspaceId, ...topicValues })
      .returning();
    const base = new Date('2026-12-01T00:00:00.000Z').getTime();
    await testDB.insert(messages).values(
      rows.map((row) => ({
        content: row.content,
        createdAt: new Date(base + row.seconds * 1000),
        id: row.id,
        role: row.role,
        topicId: topic.id,
        userId: ownerId,
        workspaceId,
      })),
    );
    return topic;
  };

  it("returns null for a topic under another member's private agent", async () => {
    const topic = await seedTopicWithMessages({ agentId: `agt-private-${ownerId}` }, [
      { content: 'hidden', id: `msg-priv-${ownerId}`, role: 'user', seconds: 1 },
    ]);
    const member = topicRouter.createCaller({ userId: memberId, workspaceId } as any);

    await expect(member.getTopicPreview({ topicId: topic.id })).resolves.toBeNull();
  });

  it('allows a workspace member to preview a topic under a public workspace agent', async () => {
    const topic = await seedTopicWithMessages({ agentId: `agt-public-${ownerId}` }, [
      { content: 'shared hello', id: `msg-pub-${ownerId}`, role: 'user', seconds: 1 },
    ]);
    const member = topicRouter.createCaller({ userId: memberId, workspaceId } as any);

    const result = await member.getTopicPreview({ topicId: topic.id });

    expect(result).not.toBeNull();
    expect(result!.matchedMessageId).toBeNull();
    expect(result!.items.map((item) => item.id)).toEqual([`msg-pub-${ownerId}`]);
  });

  it('falls back to latest messages when aroundMessageId is unknown', async () => {
    const topic = await seedTopicWithMessages({}, [
      { content: 'm1', id: `msg-u1-${ownerId}`, role: 'user', seconds: 1 },
      { content: 'm2', id: `msg-u2-${ownerId}`, role: 'assistant', seconds: 2 },
      { content: 'm3', id: `msg-u3-${ownerId}`, role: 'user', seconds: 3 },
    ]);
    const owner = topicRouter.createCaller({ userId: ownerId, workspaceId } as any);

    const result = await owner.getTopicPreview({
      aroundMessageId: 'msg-does-not-exist',
      limit: 2,
      topicId: topic.id,
    });

    expect(result).not.toBeNull();
    expect(result!.matchedMessageId).toBeNull();
    expect(result!.hasEarlier).toBe(true);
    expect(result!.hasLater).toBe(false);
    expect(result!.items.map((item) => item.id)).toEqual([
      `msg-u2-${ownerId}`,
      `msg-u3-${ownerId}`,
    ]);
  });

  it('returns null when the topic does not exist', async () => {
    const owner = topicRouter.createCaller({ userId: ownerId, workspaceId } as any);

    await expect(owner.getTopicPreview({ topicId: 'tpc_missing' })).resolves.toBeNull();
  });

  it('returns latest non-empty user/assistant messages in chronological order and truncates long content', async () => {
    const longContent = 'a'.repeat(1600);
    const topic = await seedTopicWithMessages({}, [
      { content: 'm1', id: `msg-1-${ownerId}`, role: 'user', seconds: 1 },
      { content: '   ', id: `msg-empty-${ownerId}`, role: 'assistant', seconds: 2 },
      { content: 'tool payload', id: `msg-tool-${ownerId}`, role: 'tool', seconds: 3 },
      { content: 'm2', id: `msg-2-${ownerId}`, role: 'assistant', seconds: 4 },
      { content: 'm3', id: `msg-3-${ownerId}`, role: 'user', seconds: 5 },
      { content: longContent, id: `msg-4-${ownerId}`, role: 'assistant', seconds: 6 },
    ]);
    const owner = topicRouter.createCaller({ userId: ownerId, workspaceId } as any);

    const result = await owner.getTopicPreview({ limit: 3, topicId: topic.id });

    expect(result).not.toBeNull();
    expect(result!.matchedMessageId).toBeNull();
    expect(result!.total).toBe(4);
    expect(result!.hasEarlier).toBe(true);
    expect(result!.hasLater).toBe(false);
    expect(result!.items.map((item) => item.id)).toEqual([
      `msg-2-${ownerId}`,
      `msg-3-${ownerId}`,
      `msg-4-${ownerId}`,
    ]);
    expect(result!.items[2].content).toHaveLength(1501);
    expect(result!.items[2].content.endsWith('…')).toBe(true);
  });

  it('centers around aroundMessageId with hasEarlier and hasLater flags', async () => {
    const topic = await seedTopicWithMessages(
      {},
      Array.from({ length: 8 }, (_, index) => ({
        content: `message ${index + 1}`,
        id: `msg-c-${index + 1}-${ownerId}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        seconds: index + 1,
      })),
    );
    const owner = topicRouter.createCaller({ userId: ownerId, workspaceId } as any);

    const targetId = `msg-c-4-${ownerId}`;
    const result = await owner.getTopicPreview({
      aroundMessageId: targetId,
      limit: 4,
      topicId: topic.id,
    });

    expect(result).not.toBeNull();
    expect(result!.matchedMessageId).toBe(targetId);
    expect(result!.hasEarlier).toBe(true);
    expect(result!.hasLater).toBe(true);
    expect(result!.total).toBe(8);
    expect(result!.items.map((item) => item.id)).toEqual([
      `msg-c-3-${ownerId}`,
      `msg-c-4-${ownerId}`,
      `msg-c-5-${ownerId}`,
      `msg-c-6-${ownerId}`,
    ]);
  });

  it('forwards highlightQuery so long matched messages retain the keyword window', async () => {
    const longContent = `${'x'.repeat(2100)}needle-token${'y'.repeat(1200)}`;
    const targetId = `msg-hl-${ownerId}`;
    const topic = await seedTopicWithMessages({}, [
      { content: longContent, id: targetId, role: 'assistant', seconds: 1 },
    ]);
    const owner = topicRouter.createCaller({ userId: ownerId, workspaceId } as any);

    const result = await owner.getTopicPreview({
      aroundMessageId: targetId,
      highlightQuery: 'needle-token',
      limit: 5,
      topicId: topic.id,
    });

    expect(result).not.toBeNull();
    expect(result!.matchedMessageId).toBe(targetId);
    expect(result!.items[0].content.startsWith('…')).toBe(true);
    expect(result!.items[0].content.endsWith('…')).toBe(true);
    expect(result!.items[0].content).toContain('needle-token');
  });
});
