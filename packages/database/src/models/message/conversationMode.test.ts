import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { messages, topics, users } from '../../schemas';
import { TopicModel } from '../topic';
import { MessageModel } from './index';

const db = await getTestDB();
const userId = 'conversation-mode-owner';
const otherId = 'conversation-mode-other';
const model = new MessageModel(db, userId);

beforeEach(async () => {
  await db.insert(users).values([{ id: userId }, { id: otherId }]);
  await db.insert(topics).values({ id: 'mode-topic', metadata: { boundDeviceId: 'keep' }, userId });
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, otherId));
});

const topic = async () => (await db.select().from(topics).where(eq(topics.id, 'mode-topic')))[0];

describe('conversation mode commit', () => {
  it('only commits agent mode once the topic has a user turn and upgrades legacy chat topics', async () => {
    const topicModel = new TopicModel(db, userId);
    expect(await topicModel.resolveConversationMode('mode-topic', 'chat')).toBe('agent');
    expect((await topic()).metadata?.conversationMode).toBeUndefined();
    await model.create({ content: 'legacy', role: 'user', topicId: 'mode-topic' });
    expect(await topicModel.resolveConversationMode('mode-topic', 'chat')).toBe('agent');
    expect((await topic()).metadata?.conversationMode).toBe('agent');

    await db
      .update(topics)
      .set({ metadata: { boundDeviceId: 'keep', conversationMode: 'chat' } })
      .where(eq(topics.id, 'mode-topic'));
    expect(await topicModel.resolveConversationMode('mode-topic', 'chat')).toBe('agent');
    expect((await topic()).metadata).toMatchObject({
      boundDeviceId: 'keep',
      conversationMode: 'agent',
    });
  });

  it('upgrades a historical chat topic to agent mode when a new turn is appended', async () => {
    await db
      .update(topics)
      .set({ metadata: { boundDeviceId: 'keep', conversationMode: 'chat' } })
      .where(eq(topics.id, 'mode-topic'));

    await model.createUserAndAssistantMessages({
      assistantMessage: { content: '', role: 'assistant', topicId: 'mode-topic' },
      userMessage: {
        content: 'run',
        metadata: { conversationMode: 'agent' },
        role: 'user',
        topicId: 'mode-topic',
      },
    });

    expect((await topic()).metadata).toMatchObject({
      boundDeviceId: 'keep',
      conversationMode: 'agent',
    });
    expect(await db.select().from(messages).where(eq(messages.topicId, 'mode-topic'))).toHaveLength(
      2,
    );
  });

  it('rolls the mode back if saving a message relation fails', async () => {
    await expect(
      model.create({
        content: 'hello',
        files: ['missing-file'],
        metadata: { conversationMode: 'chat' },
        role: 'user',
        topicId: 'mode-topic',
      }),
    ).rejects.toThrow();
    expect((await topic()).metadata?.conversationMode).toBeUndefined();
    await model.create({
      content: 'try again',
      metadata: { conversationMode: 'agent' },
      role: 'user',
      topicId: 'mode-topic',
    });
    expect((await topic()).metadata?.conversationMode).toBe('agent');
  });

  it('does not lock a welcome message or an assistant placeholder and normalizes a legacy chat send', async () => {
    await model.create({
      content: 'welcome',
      metadata: { conversationMode: 'agent' },
      role: 'assistant',
      topicId: 'mode-topic',
    });
    expect((await topic()).metadata?.conversationMode).toBeUndefined();
    await model.create({
      content: 'hello',
      metadata: { conversationMode: 'chat' },
      role: 'user',
      topicId: 'mode-topic',
    });
    expect((await topic()).metadata?.conversationMode).toBe('agent');
  });

  it('cannot lock or append a turn to another user topic', async () => {
    await expect(
      new MessageModel(db, otherId).create({
        content: 'intrusion',
        metadata: { conversationMode: 'chat' },
        role: 'user',
        topicId: 'mode-topic',
      }),
    ).rejects.toThrow();
    expect((await topic()).metadata?.conversationMode).toBeUndefined();
    expect(await db.select().from(messages).where(eq(messages.topicId, 'mode-topic'))).toHaveLength(
      0,
    );
  });

  it('preserves the committed mode across stale metadata replacement and merge', async () => {
    await model.create({
      content: 'hello',
      metadata: { conversationMode: 'agent' },
      role: 'user',
      topicId: 'mode-topic',
    });
    const topicModel = new TopicModel(db, userId);
    await topicModel.update('mode-topic', { metadata: { conversationMode: 'chat' } });
    expect((await topic()).metadata?.conversationMode).toBe('agent');
    await topicModel.updateMetadata('mode-topic', { conversationMode: 'chat' });
    expect((await topic()).metadata?.conversationMode).toBe('agent');
  });

  it('refuses to resolve a mode for a topic the caller cannot see', async () => {
    const topicModel = new TopicModel(db, userId);

    await expect(topicModel.resolveConversationMode('missing-topic', 'chat')).rejects.toThrow(
      'Conversation topic is unavailable',
    );
    await expect(
      new TopicModel(db, otherId).resolveConversationMode('mode-topic', 'chat'),
    ).rejects.toThrow('Conversation topic is unavailable');
  });

  it('keeps the stored metadata when a later turn repeats the committed mode', async () => {
    await model.create({
      content: 'first',
      metadata: { conversationMode: 'agent' },
      role: 'user',
      topicId: 'mode-topic',
    });
    const committed = (await topic()).metadata;

    await model.create({
      content: 'second',
      metadata: { conversationMode: 'agent' },
      role: 'user',
      topicId: 'mode-topic',
    });

    expect((await topic()).metadata).toEqual(committed);
    expect(await db.select().from(messages).where(eq(messages.topicId, 'mode-topic'))).toHaveLength(
      2,
    );
  });

  it('commits the mode for a share-runtime instance that opted into visitor rows', async () => {
    const shareRuntime = new MessageModel(db, userId, undefined, undefined, {
      includeShareVisitor: true,
    });

    await shareRuntime.create({
      content: 'visitor turn',
      metadata: { conversationMode: 'agent' },
      role: 'user',
      topicId: 'mode-topic',
    });

    expect((await topic()).metadata?.conversationMode).toBe('agent');
  });

  it('keeps the committed mode when a stale snapshot nulls the metadata', async () => {
    await model.create({
      content: 'hello',
      metadata: { conversationMode: 'agent' },
      role: 'user',
      topicId: 'mode-topic',
    });

    await new TopicModel(db, userId).update('mode-topic', { metadata: null as any });

    expect((await topic()).metadata?.conversationMode).toBe('agent');
  });
});
