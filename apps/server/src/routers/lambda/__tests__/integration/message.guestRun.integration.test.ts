// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import {
  agents,
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  messagePlugins,
  messages,
  topics,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messageRouter } from '../../message';
import { topicRouter } from '../../topic';
import { cleanupTestUser, createTestContext, createTestUser } from './setup';

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { getFileAccessUrl: vi.fn().mockResolvedValue('mock-url') };
  }),
}));

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

/** An Agent's owner opening the topic their Agent answered another person's Channel request in. */
describe("reading a guest's Channel run", () => {
  const topicId = 'tpc_guest_run';
  let ownerId: string;
  let guestId: string;
  let channelId: string;

  const caller = (userId: string) => ({
    message: messageRouter.createCaller(createTestContext(userId)),
    topic: topicRouter.createCaller(createTestContext(userId)),
  });

  beforeEach(async () => {
    testDB = await getTestDB();
    ownerId = await createTestUser(testDB);
    guestId = await createTestUser(testDB);
    const [agent] = await testDB
      .insert(agents)
      .values({ title: 'Miles', userId: ownerId })
      .returning();
    const [channel] = await testDB
      .insert(channels)
      .values({ title: 'general', userId: ownerId })
      .returning();
    channelId = channel.id;
    const [, guest, agentMember] = await testDB
      .insert(channelMembers)
      .values([
        { actorType: 'user', channelId, role: 'owner', userId: ownerId },
        { actorType: 'user', channelId, role: 'member', userId: guestId },
        { actorType: 'agent', agentId: agent.id, channelId, config: {}, name: 'Miles' },
      ])
      .returning();
    await testDB.insert(topics).values({
      agentId: agent.id,
      id: topicId,
      metadata: { workingDirectory: '/private' },
      senderId: guestId,
      title: 'Analyse artideck',
      trigger: 'channel',
      userId: ownerId,
    });
    const [request] = await testDB
      .insert(channelMessages)
      .values({
        channelId,
        content: 'Analyse artideck',
        requestKey: 'request',
        routingStatus: 'assigned',
        sequence: 1,
        userId: guestId,
      })
      .returning();
    await testDB.insert(channelJobs).values({
      channelId,
      memberId: agentMember.id,
      messageId: request.id,
      requesterMemberId: guest.id,
      topicId,
    });
    const row = { agentId: agent.id, topicId, userId: ownerId };
    await testDB.insert(messages).values([
      { ...row, content: 'Analyse artideck', createdAt: new Date(1), id: 'g-1', role: 'user' },
      {
        ...row,
        content: 'Done',
        createdAt: new Date(2),
        id: 'g-2',
        parentId: 'g-1',
        reasoning: { content: 'thinking' },
        role: 'assistant',
      },
      {
        ...row,
        content: 'raw result',
        createdAt: new Date(3),
        id: 'g-3',
        parentId: 'g-2',
        role: 'tool',
      },
    ]);
    await testDB
      .insert(messagePlugins)
      .values({ id: 'g-3', state: { rows: 1 }, toolCallId: 'call', userId: ownerId });
  });

  afterEach(async () => {
    await cleanupTestUser(testDB, ownerId);
    await cleanupTestUser(testDB, guestId);
  });

  it("opens for the Agent's owner, with its tool results and reasoning", async () => {
    const { message, topic } = caller(ownerId);

    const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);
    expect(ids(await message.getMessages({ topicId }))).toEqual(['g-1', 'g-2', 'g-3']);
    expect(ids((await message.getMessagesByCursor({ topicId })).messages)).toEqual([
      'g-1',
      'g-2',
      'g-3',
    ]);
    expect(await message.getToolResultPayload({ messageId: 'g-3' })).toEqual({
      content: 'raw result',
      pluginState: { rows: 1 },
    });
    expect(await message.getToolResultPayloads({ messageIds: ['g-3'] })).toHaveProperty('g-3');
    expect(await message.getReasonings({ messageIds: ['g-2'] })).toEqual({
      'g-2': { content: 'thinking' },
    });
    // The guest's run settings stay out of the row.
    expect(await topic.getTopicDetail({ id: topicId })).toMatchObject({
      id: topicId,
      metadata: null,
      title: 'Analyse artideck',
    });
  });

  it('stays closed to writes', async () => {
    const { message, topic } = caller(ownerId);

    await expect(
      topic.updateTopic({ id: topicId, value: { title: 'Mine' } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      message.update({ id: 'g-2', topicId, value: { content: 'edited' } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('closes once the owner is no longer in the Channel', async () => {
    await testDB
      .update(channelMembers)
      .set({ status: 'left' })
      .where(eq(channelMembers.userId, ownerId));
    const { message, topic } = caller(ownerId);

    expect(await message.getMessages({ topicId })).toEqual([]);
    expect((await message.getMessagesByCursor({ topicId })).messages).toEqual([]);
    expect(await message.getToolResultPayload({ messageId: 'g-3' })).toBeUndefined();
    expect(await message.getReasonings({ messageIds: ['g-2'] })).toEqual({});
    expect(await topic.getTopicDetail({ id: topicId })).toBeNull();
  });
});
