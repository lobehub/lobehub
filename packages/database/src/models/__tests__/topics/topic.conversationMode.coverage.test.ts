// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';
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

describe('the first agent message of a topic', () => {
  it.each([
    ['nothing', null, {}],
    ['a JSON null', 'null', {}],
    ['an array', '[{"boundDeviceId":"lost"}]', {}],
    ['an object', '{"boundDeviceId":"keep"}', { boundDeviceId: 'keep' }],
  ])('commits the mode over %s', async (_name, metadata, kept) => {
    await serverDB
      .update(topics)
      .set({ metadata: sql`${metadata}::jsonb` })
      .where(eq(topics.id, topicId));
    const model = new MessageModel(serverDB, userId);
    for (const content of ['one', 'two'])
      await model.create({
        content,
        metadata: { conversationMode: 'agent' },
        role: 'user',
        topicId,
      });

    const [row] = await serverDB.select().from(topics).where(eq(topics.id, topicId));
    expect(row.metadata).toEqual({ ...kept, conversationMode: 'agent' });
  });
});

describe('TopicModel.resolveConversationMode · caller validator', () => {
  it('hands the stored metadata to the validator before resolving the mode', async () => {
    await serverDB.insert(topics).values({
      id: 'topic-mode-validate',
      metadata: { conversationMode: 'chat' },
      userId,
    });
    const seen: unknown[] = [];

    const mode = await new TopicModel(serverDB, userId).resolveConversationMode(
      'topic-mode-validate',
      'chat',
      (metadata) => seen.push(metadata),
    );

    expect(mode).toBe('agent');
    expect(seen).toEqual([{ conversationMode: 'chat' }]);
  });
});
