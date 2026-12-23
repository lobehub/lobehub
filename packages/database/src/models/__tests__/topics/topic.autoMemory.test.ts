import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messages, threads, topics, users, userSettings, workspaces } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { TopicModel } from '../../topic';
import { filterMemoryEnabledUserIds } from '../../userMemory/autoMemory';

const userId = 'auto-memory-user';
const otherId = 'auto-memory-other';
const serverDB: LobeChatDatabase = await getTestDB();
const model = new TopicModel(serverDB, userId);

const now = new Date('2026-12-20T12:00:00.000Z');
const minutesAgo = (n: number) => new Date(now.getTime() - n * 60_000);
const options = {
  activeAfter: minutesAgo(90 * 24 * 60),
  idleBefore: minutesAgo(30),
  limit: 10,
  minUserMessages: 3,
};

const addTopic = async (
  id: string,
  {
    last = minutesAgo(60),
    messageExtra = {},
    turns = 3,
    ...extra
  }: Partial<typeof topics.$inferInsert> & {
    last?: Date;
    messageExtra?: Partial<typeof messages.$inferInsert>;
    turns?: number;
  } = {},
) => {
  await serverDB.insert(topics).values({ id, updatedAt: last, userId, ...extra });
  await serverDB.insert(messages).values(
    Array.from({ length: turns }).flatMap((_, i) => {
      const at = new Date(last.getTime() - (turns - i - 1) * 60_000);
      const base = { topicId: id, userId, workspaceId: extra.workspaceId, ...messageExtra };
      return [
        { ...base, content: `q${i}`, createdAt: new Date(at.getTime() - 1000), role: 'user' },
        { ...base, content: `a${i}`, createdAt: at, role: 'assistant' },
      ];
    }),
  );
};

const listIds = async () => (await model.listTopicsForAutoMemory(options)).map((t) => t.id);
const getTopic = async (id: string) =>
  (await serverDB.query.topics.findFirst({ where: (t, { eq }) => eq(t.id, id) }))!;

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherId }]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('listTopicsForAutoMemory', () => {
  it('lists quiet conversations newest first, with the time of their last message', async () => {
    await addTopic('older', { last: minutesAgo(600) });
    await addTopic('newer', { last: minutesAgo(45), trigger: 'chat' });

    expect(await model.listTopicsForAutoMemory(options)).toEqual([
      { id: 'newer', lastMessageAt: minutesAgo(45).toISOString() },
      { id: 'older', lastMessageAt: minutesAgo(600).toISOString() },
    ]);
    expect(await model.listTopicsForAutoMemory({ ...options, limit: 1 })).toHaveLength(1);
  });

  it('skips conversations that are still going, too short or too old', async () => {
    await addTopic('active', { last: minutesAgo(5) });
    await addTopic('short', { turns: 2 });
    await addTopic('ancient', { last: minutesAgo(100 * 24 * 60) });

    expect(await listIds()).toEqual([]);
  });

  it('skips conversations the owner did not type or that belong to a workspace', async () => {
    await serverDB
      .insert(workspaces)
      .values({ id: 'ws-auto', name: 'ws', primaryOwnerId: userId, slug: 'ws-auto' });
    await addTopic('workspace', { workspaceId: 'ws-auto' });
    await addTopic('visitor', { senderId: otherId });
    for (const trigger of ['channel', 'eval', 'cron', 'task', 'bot', 'webhook'])
      await addTopic(trigger, { trigger });
    await addTopic('foreign', { messageExtra: { userId: otherId }, userId: otherId });

    expect(await listIds()).toEqual([]);
  });

  it('does not count what was said inside a thread', async () => {
    await addTopic('threaded', { turns: 1 });
    await serverDB
      .insert(threads)
      .values({ id: 'thd', topicId: 'threaded', type: 'standalone', userId });
    await serverDB.insert(messages).values(
      ['1', '2', '3'].map((n) => ({
        content: n,
        createdAt: minutesAgo(50),
        role: 'user',
        threadId: 'thd',
        topicId: 'threaded',
        userId,
      })),
    );

    expect(await listIds()).toEqual([]);
    expect(await model.listAutoMemoryMessages('threaded')).toHaveLength(2);
  });
});

describe('claimAutoMemoryTopic', () => {
  it('lets one of two overlapping runs take a topic and keeps its place in the list', async () => {
    await addTopic('t', { metadata: { model: 'keep-me' } as never });
    const [topic] = await model.listTopicsForAutoMemory(options);

    const claims = await Promise.all([
      model.claimAutoMemoryTopic(topic, now),
      model.claimAutoMemoryTopic(topic, now),
    ]);

    expect(claims.filter(Boolean)).toEqual([{ previous: {} }]);
    expect(await listIds()).toEqual([]);
    const row = await getTopic('t');
    expect(row.updatedAt).toEqual(minutesAgo(60));
    expect(row.metadata).toMatchObject({ model: 'keep-me', userMemoryExtractStatus: 'pending' });
  });

  it('lists the topic again once it has newer messages', async () => {
    await addTopic('t');
    const [topic] = await model.listTopicsForAutoMemory(options);
    await model.claimAutoMemoryTopic(topic, now);
    await model.settleAutoMemoryTopic(
      't',
      { lastMessageAt: topic.lastMessageAt, lastRunAt: now.toISOString() },
      'completed',
    );
    expect(await listIds()).toEqual([]);

    const later = new Date(now.getTime() + 60_000);
    await serverDB
      .insert(messages)
      .values({ content: 'more', createdAt: later, role: 'user', topicId: 't', userId });
    await serverDB.update(topics).set({ updatedAt: later });

    const listed = await model.listTopicsForAutoMemory({
      ...options,
      idleBefore: new Date(later.getTime() + 60_000),
    });
    expect(listed).toEqual([{ id: 't', lastMessageAt: later.toISOString() }]);
  });

  it('lists the topic again when a failed run puts the previous state back', async () => {
    await addTopic('t');
    const [topic] = await model.listTopicsForAutoMemory(options);
    const claim = await model.claimAutoMemoryTopic(topic, now);
    await model.settleAutoMemoryTopic('t', { ...claim!.previous, failedAttempts: 1 }, 'failed');

    expect(await listIds()).toEqual(['t']);
  });

  it('returns null when the topic is no longer there', async () => {
    expect(
      await model.claimAutoMemoryTopic(
        { id: 'missing-topic', lastMessageAt: now.toISOString() },
        now,
      ),
    ).toBeNull();
  });
});

describe('resetMemoryExtractStatus', () => {
  it('does not let automatic extraction bring deleted memories back', async () => {
    await addTopic('t');
    expect(await listIds()).toEqual(['t']);

    await model.resetMemoryExtractStatus();

    expect(await listIds()).toEqual([]);
    const row = await getTopic('t');
    expect(row.updatedAt).toEqual(minutesAgo(60));
    // Still counts as never analysed for the analysis the user starts themselves.
    expect(row.metadata?.userMemoryExtractStatus).toBe('pending');
    expect(row.metadata?.userMemoryExtractRunState?.lastRunAt).toBeUndefined();
    expect(await model.countTopicsForMemoryExtractor()).toBe(1);
  });
});

describe('filterMemoryEnabledUserIds', () => {
  it('drops users who turned memory off, are banned or do not exist', async () => {
    await serverDB.insert(users).values([{ id: 'off' }, { banned: true, id: 'banned' }]);
    await serverDB.insert(userSettings).values({ id: 'off', memory: { enabled: false } });

    expect(
      await filterMemoryEnabledUserIds(serverDB, [userId, 'off', 'banned', 'missing', otherId]),
    ).toEqual([otherId, userId]);
    expect(await filterMemoryEnabledUserIds(serverDB, [])).toEqual([]);
  });
});
