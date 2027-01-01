// @vitest-environment node
import { inArray, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messages, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'topic-preview-user';
const otherUserId = 'topic-preview-other-user';
const testUserIds = [userId, otherUserId];

const cleanup = async () => {
  await serverDB.delete(users).where(inArray(users.id, testUserIds));
};

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(cleanup);

describe('MessageModel.queryTopicPreviewMessages', () => {
  it('isolates topic previews by user ownership', async () => {
    const topicId = 'topic-preview-owned';
    await serverDB.insert(topics).values({ id: topicId, title: 'Private', userId });
    await serverDB.insert(messages).values({
      content: 'secret message',
      id: 'topic-preview-secret',
      role: 'user',
      topicId,
      userId,
    });

    const otherModel = new MessageModel(serverDB, otherUserId);
    const result = await otherModel.queryTopicPreviewMessages({ topicId });

    expect(result).toEqual({
      hasEarlier: false,
      hasLater: false,
      items: [],
      matchedMessageId: null,
      total: 0,
    });
  });

  it('returns latest non-empty user/assistant messages chronologically and truncates long content', async () => {
    const topicId = 'topic-preview-latest';
    const base = new Date('2026-12-01T00:00:00.000Z').getTime();
    await serverDB.insert(topics).values({ id: topicId, title: 'Latest', userId });
    await serverDB.insert(messages).values([
      {
        content: 'm1',
        createdAt: new Date(base + 1000),
        id: 'tp-m1',
        role: 'user',
        topicId,
        userId,
      },
      {
        content: '   ',
        createdAt: new Date(base + 2000),
        id: 'tp-empty',
        role: 'assistant',
        topicId,
        userId,
      },
      {
        content: 'tool output',
        createdAt: new Date(base + 3000),
        id: 'tp-tool',
        role: 'tool',
        topicId,
        userId,
      },
      {
        content: 'm2',
        createdAt: new Date(base + 4000),
        id: 'tp-m2',
        role: 'assistant',
        topicId,
        userId,
      },
      {
        content: 'm3',
        createdAt: new Date(base + 5000),
        id: 'tp-m3',
        role: 'user',
        topicId,
        userId,
      },
      {
        content: 'x'.repeat(1600),
        createdAt: new Date(base + 6000),
        id: 'tp-m4',
        role: 'assistant',
        topicId,
        userId,
      },
    ]);

    const model = new MessageModel(serverDB, userId);
    const result = await model.queryTopicPreviewMessages({ limit: 3, topicId });

    expect(result.matchedMessageId).toBeNull();
    expect(result.total).toBe(4);
    expect(result.hasEarlier).toBe(true);
    expect(result.hasLater).toBe(false);
    expect(result.items.map((item) => item.id)).toEqual(['tp-m2', 'tp-m3', 'tp-m4']);
    expect(result.items[2].content).toHaveLength(1501);
    expect(result.items[2].content.endsWith('…')).toBe(true);
  });

  it('centers around aroundMessageId using id as tie-breaker for equal createdAt', async () => {
    const topicId = 'topic-preview-ties';
    const sameTime = new Date('2026-12-02T00:00:00.000Z');
    await serverDB.insert(topics).values({ id: topicId, title: 'Ties', userId });
    await serverDB.insert(messages).values(
      Array.from({ length: 6 }, (_, index) => ({
        content: `msg ${index + 1}`,
        createdAt: sameTime,
        id: `tp-eq-${index + 1}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        topicId,
        userId,
      })),
    );

    const model = new MessageModel(serverDB, userId);
    const result = await model.queryTopicPreviewMessages({
      aroundMessageId: 'tp-eq-3',
      limit: 4,
      topicId,
    });

    expect(result.matchedMessageId).toBe('tp-eq-3');
    expect(result.hasEarlier).toBe(true);
    expect(result.hasLater).toBe(true);
    expect(result.total).toBe(6);
    expect(result.items.map((item) => item.id)).toEqual([
      'tp-eq-2',
      'tp-eq-3',
      'tp-eq-4',
      'tp-eq-5',
    ]);
  });

  it('falls back to latest messages when aroundMessageId is not found', async () => {
    const topicId = 'topic-preview-missing-anchor';
    const base = new Date('2026-12-03T00:00:00.000Z').getTime();
    await serverDB.insert(topics).values({ id: topicId, title: 'Fallback', userId });
    await serverDB.insert(messages).values(
      Array.from({ length: 4 }, (_, index) => ({
        content: `msg ${index + 1}`,
        createdAt: new Date(base + index * 1000),
        id: `tp-fb-${index + 1}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        topicId,
        userId,
      })),
    );

    const model = new MessageModel(serverDB, userId);
    const result = await model.queryTopicPreviewMessages({
      aroundMessageId: 'tp-non-existent',
      limit: 2,
      topicId,
    });

    expect(result.matchedMessageId).toBeNull();
    expect(result.hasEarlier).toBe(true);
    expect(result.hasLater).toBe(false);
    expect(result.total).toBe(4);
    expect(result.items.map((item) => item.id)).toEqual(['tp-fb-3', 'tp-fb-4']);
  });

  it('preserves microsecond timestamp boundaries without duplicating the anchor message', async () => {
    const topicId = 'topic-preview-microseconds';
    await serverDB.insert(topics).values({ id: topicId, title: 'Microseconds', userId });
    await serverDB.insert(messages).values([
      {
        content: 'first',
        createdAt: sql`'2026-12-04T00:00:00.123100Z'::timestamptz`,
        id: 'tp-us-1',
        role: 'user',
        topicId,
        userId,
      },
      {
        content: 'middle',
        createdAt: sql`'2026-12-04T00:00:00.123456Z'::timestamptz`,
        id: 'tp-us-2',
        role: 'assistant',
        topicId,
        userId,
      },
      {
        content: 'third',
        createdAt: sql`'2026-12-04T00:00:00.123789Z'::timestamptz`,
        id: 'tp-us-3',
        role: 'user',
        topicId,
        userId,
      },
    ]);

    const model = new MessageModel(serverDB, userId);
    const result = await model.queryTopicPreviewMessages({
      aroundMessageId: 'tp-us-2',
      limit: 4,
      topicId,
    });

    expect(result.matchedMessageId).toBe('tp-us-2');
    expect(result.hasEarlier).toBe(false);
    expect(result.hasLater).toBe(false);
    expect(result.total).toBe(3);
    expect(result.items.map((item) => item.id)).toEqual(['tp-us-1', 'tp-us-2', 'tp-us-3']);
  });

  it('excludes system-authored user prompts from automated task topics', async () => {
    const topicId = 'topic-preview-automated-task';
    await serverDB
      .insert(topics)
      .values({ id: topicId, title: 'Task run', trigger: 'task', userId });
    await serverDB.insert(messages).values([
      {
        content: 'automated prompt',
        createdAt: new Date('2026-12-05T00:00:01.000Z'),
        id: 'tp-task-prompt',
        role: 'user',
        topicId,
        userId,
      },
      {
        content: 'assistant result',
        createdAt: new Date('2026-12-05T00:00:02.000Z'),
        id: 'tp-task-reply',
        role: 'assistant',
        topicId,
        userId,
      },
    ]);

    const model = new MessageModel(serverDB, userId);
    const result = await model.queryTopicPreviewMessages({ topicId });

    expect(result.total).toBe(1);
    expect(result.items.map((item) => item.id)).toEqual(['tp-task-reply']);
  });

  it('centers truncation around highlightQuery for the matched long message while head-truncating neighbors', async () => {
    const topicId = 'topic-preview-highlight-window';
    const base = new Date('2026-12-06T00:00:00.000Z').getTime();
    const matchedContent = `${'a'.repeat(2100)}target-keyword${'b'.repeat(1200)}`;
    const neighborContent = `${'c'.repeat(2100)}target-keyword${'d'.repeat(200)}`;
    await serverDB.insert(topics).values({ id: topicId, title: 'Long match', userId });
    await serverDB.insert(messages).values([
      {
        content: neighborContent,
        createdAt: new Date(base + 1000),
        id: 'tp-long-neighbor',
        role: 'user',
        topicId,
        userId,
      },
      {
        content: matchedContent,
        createdAt: new Date(base + 2000),
        id: 'tp-long-matched',
        role: 'assistant',
        topicId,
        userId,
      },
    ]);

    const model = new MessageModel(serverDB, userId);
    const result = await model.queryTopicPreviewMessages({
      aroundMessageId: 'tp-long-matched',
      highlightQuery: 'target-keyword',
      limit: 5,
      topicId,
    });

    const neighbor = result.items.find((item) => item.id === 'tp-long-neighbor');
    const matched = result.items.find((item) => item.id === 'tp-long-matched');
    expect(neighbor?.content).toHaveLength(1501);
    expect(neighbor?.content.includes('target-keyword')).toBe(false);
    expect(neighbor?.content.startsWith('…')).toBe(false);
    expect(matched?.content.startsWith('…')).toBe(true);
    expect(matched?.content.endsWith('…')).toBe(true);
    expect(matched?.content.length).toBeLessThanOrEqual(1502);
    expect(matched?.content).toContain('target-keyword');
  });

  it('hydrates sender and compact sender metadata for user messages only', async () => {
    const topicId = 'topic-preview-sender-hydration';
    const base = new Date('2026-12-07T00:00:00.000Z').getTime();
    await serverDB
      .update(users)
      .set({ avatar: null, fullName: 'Alice Owner', username: 'alice' })
      .where(inArray(users.id, [userId]));
    await serverDB
      .update(users)
      .set({
        avatar: 'https://example.com/bob.png',
        fullName: 'Bob Teammate',
        username: 'bob',
      })
      .where(inArray(users.id, [otherUserId]));

    await serverDB.insert(topics).values({ id: topicId, title: 'Senders', userId });
    await serverDB.insert(messages).values([
      {
        content: 'hello from avatar-less user',
        createdAt: new Date(base + 1000),
        id: 'tp-sender-user',
        metadata: {
          botSender: {
            avatar: 'https://example.com/feishu.png',
            fullName: 'Feishu Caller',
            id: 'ou_1',
            platform: 'feishu',
          },
          trigger: 'bot',
          usage: { totalTokens: 999 },
        },
        role: 'user',
        topicId,
        userId,
      },
      {
        content: 'hello from assistant',
        createdAt: new Date(base + 2000),
        id: 'tp-sender-assistant',
        metadata: {
          trigger: 'bot',
          usage: { totalTokens: 123 },
        },
        role: 'assistant',
        topicId,
        userId,
      },
    ]);

    const model = new MessageModel(serverDB, userId);
    const result = await model.queryTopicPreviewMessages({ topicId });
    const userMsg = result.items.find((item) => item.id === 'tp-sender-user');
    const assistantMsg = result.items.find((item) => item.id === 'tp-sender-assistant');

    expect(userMsg?.sender).toEqual({
      avatar: null,
      fullName: 'Alice Owner',
      id: userId,
      username: 'alice',
    });
    expect(userMsg?.metadata).toEqual({
      botSender: {
        avatar: 'https://example.com/feishu.png',
        fullName: 'Feishu Caller',
        id: 'ou_1',
        platform: 'feishu',
      },
      trigger: 'bot',
    });
    expect(assistantMsg?.sender).toBeNull();
    expect(assistantMsg?.metadata).toBeNull();
  });
  it('centers truncation on the first matching word when the whole phrase is absent', async () => {
    const topicId = 'topic-preview-token-fallback';
    const base = new Date('2026-12-06T00:00:00.000Z').getTime();
    const content = `${'a'.repeat(1700)}needle${'b'.repeat(400)}`;
    await serverDB.insert(topics).values({ id: topicId, title: 'Token fallback', userId });
    await serverDB.insert(messages).values({
      content,
      createdAt: new Date(base + 1000),
      id: 'tp-token-matched',
      role: 'assistant',
      topicId,
      userId,
    });

    const result = await new MessageModel(serverDB, userId).queryTopicPreviewMessages({
      aroundMessageId: 'tp-token-matched',
      highlightQuery: 'absent needle',
      limit: 5,
      topicId,
    });

    const matched = result.items.find((item) => item.id === 'tp-token-matched');
    expect(matched?.content.startsWith('…')).toBe(true);
    expect(matched?.content).toHaveLength(1501);
    expect(matched?.content).toContain('needle');
  });

});
