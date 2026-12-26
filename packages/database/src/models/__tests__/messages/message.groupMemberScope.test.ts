// @vitest-environment node
import { MessageGroupType } from '@lobechat/types';
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messageGroups, messages, threads, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const userId = 'group-member-scope-user';
const topicId = 'group-member-scope-topic';
const threadId = 'group-member-scope-thread';

const serverDB: LobeChatDatabase = await getTestDB();

const deleteFixtures = async () => {
  // Cascades to the topic, its thread and the messages, so this file never
  // touches rows another test file seeded in the shared database.
  await serverDB.delete(users).where(inArray(users.id, [userId]));
};

beforeEach(async () => {
  await deleteFixtures();

  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(topics).values({ id: topicId, userId });
  await serverDB.insert(threads).values({ id: threadId, topicId, type: 'standalone', userId });
});

afterEach(async () => {
  await deleteFixtures();
});

describe('MessageModel.query groupMemberScope', () => {
  it('drops the group node when every member belongs to another conversation', async () => {
    const base = Date.parse('2024-02-01T00:00:00Z');
    await serverDB.insert(messages).values([
      {
        content: 'mainline turn',
        createdAt: new Date(base),
        id: 'scope-mainline',
        role: 'user',
        topicId,
        userId,
      },
      {
        content: 'thread turn',
        createdAt: new Date(base + 1000),
        id: 'scope-thread-1',
        role: 'user',
        threadId,
        topicId,
        userId,
      },
      {
        content: 'thread reply',
        createdAt: new Date(base + 2000),
        id: 'scope-thread-2',
        role: 'assistant',
        threadId,
        topicId,
        userId,
      },
    ]);
    await serverDB.insert(messageGroups).values({
      content: 'Summary of the thread conversation',
      createdAt: new Date(base + 3000),
      id: 'scope-group',
      topicId,
      type: MessageGroupType.Compression,
      userId,
    });
    await serverDB
      .update(messages)
      .set({ messageGroupId: 'scope-group' })
      .where(inArray(messages.id, ['scope-thread-1', 'scope-thread-2']));

    const messageModel = new MessageModel(serverDB, userId);
    const result = await messageModel.query({ topicId });

    expect(result.map((message) => message.id)).toEqual(['scope-mainline']);
  });
});
