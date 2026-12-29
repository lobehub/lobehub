// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import {
  agents,
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  messages,
  topics,
  workspaceMembers,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { and, eq } from 'drizzle-orm';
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
  let outsiderId: string;
  let workspaceId: string;

  beforeEach(async () => {
    testDB = await getTestDB();
    ownerId = await createTestUser(testDB);
    memberId = await createTestUser(testDB);
    outsiderId = await createTestUser(testDB);
    workspaceId = `ws-preview-${ownerId}`;
    await testDB
      .insert(workspaces)
      .values({ id: workspaceId, name: workspaceId, primaryOwnerId: ownerId, slug: workspaceId });
    await testDB.insert(workspaceMembers).values([
      { role: 'owner', userId: ownerId, workspaceId },
      { role: 'member', userId: memberId, workspaceId },
      { role: 'member', userId: outsiderId, workspaceId },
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
    await cleanupTestUser(testDB, outsiderId);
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

  it('previews readable channel runs (own, member run for agent owner, active guest run) and rejects outsiders, left guest runs, and trashed channels', async () => {
    const channelId = `chn-preview-${ownerId}`;
    const agentId = `agt-public-${ownerId}`;
    await testDB
      .insert(channels)
      .values({ id: channelId, title: 'preview-channel', userId: ownerId, workspaceId });
    const insertedMembers = await testDB
      .insert(channelMembers)
      .values([
        { actorType: 'user', channelId, role: 'owner', userId: ownerId },
        { actorType: 'user', channelId, role: 'member', userId: memberId },
        { actorType: 'user', channelId, role: 'member', userId: outsiderId },
        { actorType: 'agent', agentId, channelId, config: {}, name: 'Preview Agent' },
      ])
      .returning();
    const memberIdMap: Record<string, string> = {};
    for (const row of insertedMembers) memberIdMap[row.userId ?? 'agent'] = row.id;

    let sequence = 0;
    const seedChannelRun = async ({
      id,
      messageContent,
      messageId,
      senderId,
      userId,
    }: {
      id: string;
      messageContent: string;
      messageId: string;
      senderId?: string;
      userId: string;
    }) => {
      await testDB.insert(topics).values({
        agentId,
        id,
        senderId,
        title: null,
        trigger: 'channel',
        userId,
        workspaceId,
      });
      sequence += 1;
      const [channelMessage] = await testDB
        .insert(channelMessages)
        .values({
          channelId,
          content: id,
          requestKey: `req-${id}`,
          routingStatus: 'assigned',
          sequence,
          userId: senderId ?? userId,
        })
        .returning();
      await testDB.insert(channelJobs).values({
        channelId,
        memberId: memberIdMap.agent,
        messageId: channelMessage.id,
        requesterMemberId: memberIdMap[senderId ?? userId],
        topicId: id,
      });
      await testDB.insert(messages).values({
        agentId,
        content: messageContent,
        id: messageId,
        role: 'assistant',
        topicId: id,
        userId,
        workspaceId,
      });
    };

    const memberRunId = `tpc-chn-member-${ownerId}`;
    const guestRunId = `tpc-chn-guest-${ownerId}`;
    await seedChannelRun({
      id: memberRunId,
      messageContent: 'member channel reply',
      messageId: `msg-chn-member-${ownerId}`,
      userId: memberId,
    });
    await seedChannelRun({
      id: guestRunId,
      messageContent: 'guest channel reply',
      messageId: `msg-chn-guest-${ownerId}`,
      senderId: memberId,
      userId: ownerId,
    });

    const owner = topicRouter.createCaller({ userId: ownerId, workspaceId } as any);
    const member = topicRouter.createCaller({ userId: memberId, workspaceId } as any);
    const outsider = topicRouter.createCaller({ userId: outsiderId, workspaceId } as any);

    const memberOwnPreview = await member.getTopicPreview({ topicId: memberRunId });
    expect(memberOwnPreview?.items.map((item) => item.id)).toEqual([`msg-chn-member-${ownerId}`]);

    const ownerMemberPreview = await owner.getTopicPreview({ topicId: memberRunId });
    expect(ownerMemberPreview?.items.map((item) => item.id)).toEqual([`msg-chn-member-${ownerId}`]);

    const ownerGuestPreview = await owner.getTopicPreview({ topicId: guestRunId });
    expect(ownerGuestPreview?.items.map((item) => item.id)).toEqual([`msg-chn-guest-${ownerId}`]);

    await expect(outsider.getTopicPreview({ topicId: memberRunId })).resolves.toBeNull();
    await expect(outsider.getTopicPreview({ topicId: guestRunId })).resolves.toBeNull();

    // Leaving the channel hides the guest run while keeping the owner's view of the member run.
    await testDB
      .update(channelMembers)
      .set({ status: 'left' })
      .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.userId, ownerId)));
    await expect(owner.getTopicPreview({ topicId: guestRunId })).resolves.toBeNull();
    expect((await owner.getTopicPreview({ topicId: memberRunId }))?.items).toHaveLength(1);

    // Trashing the channel hides even ordinary channel runs.
    await testDB
      .update(channels)
      .set({ deletedAt: new Date(), isDeleted: true })
      .where(eq(channels.id, channelId));
    await expect(member.getTopicPreview({ topicId: memberRunId })).resolves.toBeNull();
    await expect(owner.getTopicPreview({ topicId: memberRunId })).resolves.toBeNull();
  });
});
