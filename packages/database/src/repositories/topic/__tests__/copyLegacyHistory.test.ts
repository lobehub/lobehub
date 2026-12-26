// @vitest-environment node
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents, messagePlugins, messages, threads, topics, users } from '../../../schemas';
import { TopicRepository } from '../index';

const db = await getTestDB();
const userId = 'legacy-history-owner';
const agentId = 'agt_legacy_history';
const topicId = 'tpc_legacy_history';
const repo = new TopicRepository(db, userId);

const intervention = { operationId: 'op_source', status: 'pending' as const };
const usage = { totalTokens: 17 };

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
  await db.insert(topics).values({
    agentId,
    historySummary: 'summary',
    id: topicId,
    metadata: {
      boundDeviceId: 'device',
      deviceBindingPinned: true,
      model: 'gpt-5',
      repos: ['scope/repo'],
    } as any,
    status: 'completed',
    userId,
  });
  await db
    .insert(threads)
    .values({ id: 'legacy-thread', sourceMessageId: null, topicId, type: 'continuation', userId });

  const row = { agentId, topicId, userId };
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));
  await db.insert(messages).values([
    { ...row, content: 'question', createdAt: at(0), id: 'q', role: 'user' },
    {
      ...row,
      content: 'call',
      createdAt: at(1),
      id: 'call',
      parentId: 'q',
      role: 'assistant',
      tools: [{ id: '1', intervention }, { id: '2' }],
    },
    { ...row, content: 'first', createdAt: at(2), id: 't1', parentId: 'call', role: 'tool' },
    { ...row, content: 'chained', createdAt: at(3), id: 't2', parentId: 't1', role: 'tool' },
    { ...row, content: 'parallel', createdAt: at(4), id: 't3', parentId: 'call', role: 'tool' },
    {
      ...row,
      content: 'answer',
      createdAt: at(5),
      id: 'answer',
      metadata: { operationId: 'op_source', usage },
      observationId: 'observation',
      parentId: 't1',
      role: 'assistant',
      traceId: 'trace',
    },
    { ...row, content: 'again', createdAt: at(6), id: 'next', parentId: 'answer', role: 'user' },
    {
      ...row,
      content: 'in thread',
      createdAt: at(7),
      id: 'threaded',
      role: 'assistant',
      threadId: 'legacy-thread',
    },
  ]);
  await db.insert(messagePlugins).values([
    { id: 't1', intervention, toolCallId: '1', userId },
    { id: 't2', toolCallId: '2', userId },
  ]);
});
afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

const copyOf = (id: string) =>
  db
    .select({
      content: messages.content,
      intervention: messagePlugins.intervention,
      metadata: messages.metadata,
      observationId: messages.observationId,
      threadId: messages.threadId,
      toolCallId: messagePlugins.toolCallId,
      tools: messages.tools,
      traceId: messages.traceId,
    })
    .from(messages)
    .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(eq(messages.topicId, id))
    .orderBy(asc(messages.createdAt));

type Copy = Awaited<ReturnType<typeof copyOf>>;
const named = (rows: Copy, content: string) => rows.find((row) => row.content === content)!;

describe('copying a topic of the previous engine', () => {
  it('duplicates the topic row, its metadata and every message', async () => {
    const { topic } = await repo.duplicate(topicId);

    expect(topic).toMatchObject({ historySummary: 'summary', status: 'completed' });
    expect(topic.metadata).toEqual({
      boundDeviceId: 'device',
      deviceBindingPinned: true,
      model: 'gpt-5',
      repos: ['scope/repo'],
    });
    const rows = await copyOf(topic.id);
    expect(rows.map((row) => row.content)).toEqual([
      'question',
      'call',
      'first',
      'chained',
      'parallel',
      'answer',
      'again',
      'in thread',
    ]);
    expect(named(rows, 'in thread').threadId).toBe('legacy-thread');
    expect(named(rows, 'answer')).toMatchObject({
      metadata: { copied: true, operationId: 'op_source', usage },
      observationId: 'observation',
      traceId: 'trace',
    });
    expect(named(rows, 'first').intervention).toEqual(intervention);
    const { tools } = named(rows, 'call') as { tools: any[] };
    expect(tools[0]).toEqual({ id: named(rows, 'first').toolCallId, intervention });
    expect(tools[1].id).toBe(named(rows, 'chained').toolCallId);
  });

  it('forks only the ancestors of the selected message', async () => {
    const { messages: forked, topic } = await repo.duplicate(topicId, undefined, {
      upToMessageId: 'next',
    });

    expect(topic.status).toBe('completed');
    expect(forked.map((row) => row.content)).toEqual([
      'question',
      'call',
      'first',
      'answer',
      'again',
    ]);
  });

  it('branches an edited message with the results of the calls it keeps', async () => {
    const branch = await repo.branchAtMessage(topicId, 'next', { content: 'corrected' });

    expect(branch!.topic.metadata).toEqual({
      boundDeviceId: 'device',
      editedFrom: { messageId: 'next', topicId },
      repos: ['scope/repo'],
    });
    const rows = await copyOf(branch!.topic.id);
    // A message without a stored result of its own still follows a kept parent.
    expect(rows.map((row) => row.content)).toEqual([
      'question',
      'call',
      'first',
      'chained',
      'parallel',
      'answer',
      'corrected',
    ]);
    expect(named(rows, 'answer')).toMatchObject({
      metadata: { copied: true, operationId: 'op_source', usage },
      observationId: 'observation',
      traceId: 'trace',
    });
    expect(named(rows, 'first').intervention).toEqual(intervention);
    const { tools } = named(rows, 'call') as { tools: any[] };
    expect(tools[0]).toEqual({ id: named(rows, 'first').toolCallId, intervention });
  });
});
