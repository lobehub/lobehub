// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { TopicModel } from '../../topic';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'topic-mode-guard-owner';
const otherUserId = 'topic-mode-guard-other';
const topicId = 'topic-mode-guard-topic';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB
    .insert(topics)
    .values({ id: topicId, metadata: { conversationMode: 'chat' }, userId });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('TopicModel.resolveConversationMode · committed and unavailable topics', () => {
  it('returns agent for a topic already committed to agent mode without rewriting it', async () => {
    await serverDB
      .update(topics)
      .set({ metadata: { boundDeviceId: 'keep', conversationMode: 'agent' } })
      .where(eq(topics.id, topicId));
    const [before] = await serverDB.select().from(topics).where(eq(topics.id, topicId));

    expect(await new TopicModel(serverDB, userId).resolveConversationMode(topicId, 'chat')).toBe(
      'agent',
    );

    const [after] = await serverDB.select().from(topics).where(eq(topics.id, topicId));
    expect(after.metadata).toEqual({ boundDeviceId: 'keep', conversationMode: 'agent' });
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it('throws for a topic id that does not exist', async () => {
    await expect(
      new TopicModel(serverDB, userId).resolveConversationMode('topic-mode-guard-missing', 'agent'),
    ).rejects.toThrow('Conversation topic is unavailable');
  });

  it("throws for another user's topic and leaves its legacy chat mode untouched", async () => {
    await expect(
      new TopicModel(serverDB, otherUserId).resolveConversationMode(topicId, 'chat'),
    ).rejects.toThrow('Conversation topic is unavailable');

    const [row] = await serverDB.select().from(topics).where(eq(topics.id, topicId));
    expect(row.metadata?.conversationMode).toBe('chat');
  });
});
