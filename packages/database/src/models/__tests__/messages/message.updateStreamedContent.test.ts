import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messages, topics, users, workspaces } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'message-streamed-test';
const otherUserId = 'message-streamed-test-other';
const workspaceId = 'message-streamed-workspace';
const messageModel = new MessageModel(serverDB, userId);

const read = async (id = 'm1') =>
  (await serverDB.query.messages.findFirst({ where: eq(messages.id, id) }))!;

const seed = async (metadata: Record<string, any> | null, content = 'stored') => {
  await serverDB.insert(messages).values({
    content,
    id: 'm1',
    metadata,
    reasoning: { content: 'stored reasoning' },
    role: 'assistant',
    topicId: 'topic-1',
    userId,
  });
};

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(users).where(eq(users.id, otherUserId));
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Streamed Workspace',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
  await serverDB.insert(topics).values({ id: 'topic-1', userId });
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(users).where(eq(users.id, otherUserId));
});

describe('MessageModel.updateStreamedContent', () => {
  it('writes when its seq is newer than the stored one', async () => {
    await seed({ heteroTextSnapshotSeq: 2, keep: 'me' });

    const result = await messageModel.updateStreamedContent('m1', {
      content: 'newer',
      metadata: { operationId: 'op-1' },
      textSeq: 3,
    });

    const row = await read();
    expect(result).toEqual({ applied: true });
    expect(row.content).toBe('newer');
    expect(row.metadata).toEqual({ heteroTextSnapshotSeq: 3, keep: 'me', operationId: 'op-1' });
  });

  it('writes and stamps a zero seq without a staleness guard', async () => {
    await seed({ keep: 'me' });

    const result = await messageModel.updateStreamedContent('m1', {
      content: 'first delta',
      textSeq: 0,
    });

    const row = await read();
    expect(result).toEqual({ applied: true });
    expect(row.content).toBe('first delta');
    expect(row.metadata).toEqual({ heteroTextSnapshotSeq: 0, keep: 'me' });
  });

  it('writes when the seq is equal (a redelivery)', async () => {
    await seed({ heteroTextSnapshotSeq: 3 });

    await messageModel.updateStreamedContent('m1', { content: 'again', textSeq: 3 });

    expect((await read()).content).toBe('again');
  });

  it('skips a channel whose stored seq is newer and keeps its stamp', async () => {
    await seed({ heteroReasoningSnapshotSeq: 1, heteroTextSnapshotSeq: 9 });

    const result = await messageModel.updateStreamedContent('m1', {
      content: 'older text',
      metadata: { operationId: 'op-1' },
      reasoning: { content: 'fresh reasoning' },
      reasoningSeq: 2,
      textSeq: 4,
    });

    const row = await read();
    expect(result).toEqual({ applied: true });
    expect(row.content).toBe('stored');
    expect(row.reasoning).toEqual({ content: 'fresh reasoning' });
    expect(row.metadata).toMatchObject({
      heteroReasoningSnapshotSeq: 2,
      heteroTextSnapshotSeq: 9,
      operationId: 'op-1',
    });
  });

  it('changes nothing when every guarded channel is stale', async () => {
    await seed({ heteroReasoningSnapshotSeq: 8, heteroTextSnapshotSeq: 9 });

    const result = await messageModel.updateStreamedContent('m1', {
      content: 'older text',
      metadata: { operationId: 'op-1' },
      reasoning: { content: 'older reasoning' },
      reasoningSeq: 2,
      textSeq: 4,
    });

    const row = await read();
    expect(result).toEqual({ applied: false });
    expect(row.content).toBe('stored');
    expect(row.reasoning).toEqual({ content: 'stored reasoning' });
    expect(row.metadata).toEqual({ heteroReasoningSnapshotSeq: 8, heteroTextSnapshotSeq: 9 });
  });

  // Regression: the skip only applied when BOTH seqs were given and stale, so a
  // text-only stale flush (no reasoning) still overwrote metadata and usage with
  // the older replica's values and recomputed the topic usage.
  it('changes nothing when the only passed channel is stale, usage and topic roll-up included', async () => {
    await seed(null);
    const usageA = { cost: 0.5, totalTokens: 100 };
    await messageModel.updateStreamedContent('m1', {
      content: 'newest',
      metadata: { operationId: 'op-new', usage: usageA },
      textSeq: 5,
    });
    const before = await read();
    const topicBefore = await serverDB.query.topics.findFirst({ where: eq(topics.id, 'topic-1') });

    const result = await messageModel.updateStreamedContent('m1', {
      content: 'stale text',
      metadata: { operationId: 'op-old', usage: { cost: 0.1, totalTokens: 10 } },
      textSeq: 3,
    });

    const after = await read();
    const topicAfter = await serverDB.query.topics.findFirst({ where: eq(topics.id, 'topic-1') });
    expect(result).toEqual({ applied: false });
    expect(after.content).toBe('newest');
    expect(after.metadata).toEqual(before.metadata);
    expect(after.usage).toEqual(usageA);
    expect(topicAfter?.metadata).toEqual(topicBefore?.metadata);
  });

  it('treats a missing stored seq as 0 and writes', async () => {
    await seed(null);

    await messageModel.updateStreamedContent('m1', {
      content: 'first',
      metadata: { operationId: 'op-1' },
      textSeq: 1,
    });

    const row = await read();
    expect(row.content).toBe('first');
    expect(row.metadata).toEqual({ heteroTextSnapshotSeq: 1, operationId: 'op-1' });
  });

  it('writes unconditionally when the batch carries no sequenced snapshot', async () => {
    await seed({ heteroTextSnapshotSeq: 99 });

    await messageModel.updateStreamedContent('m1', {
      content: 'raw delta text',
      metadata: { operationId: 'op-1' },
    });

    const row = await read();
    expect(row.content).toBe('raw delta text');
    expect(row.metadata).toEqual({ heteroTextSnapshotSeq: 99, operationId: 'op-1' });
  });

  it('flushes metadata alone without touching the stored content', async () => {
    await seed({ keep: 'me' }, 'unchanged');

    const result = await messageModel.updateStreamedContent('m1', {
      metadata: { operationId: 'op-2' },
    });

    const row = await read();
    expect(result).toEqual({ applied: true });
    expect(row.content).toBe('unchanged');
    expect(row.metadata).toEqual({ keep: 'me', operationId: 'op-2' });
  });

  it('moves usage to its column and leaves other users rows alone', async () => {
    await seed({ heteroTextSnapshotSeq: 1 });

    await messageModel.updateStreamedContent('m1', {
      content: 'with usage',
      metadata: { usage: { totalTokens: 12 } },
      textSeq: 2,
    });
    const row = await read();
    expect(row.usage).toEqual({ totalTokens: 12 });
    expect(row.metadata).toEqual({ heteroTextSnapshotSeq: 2 });

    const other = new MessageModel(serverDB, otherUserId);
    expect(await other.updateStreamedContent('m1', { content: 'hijack', textSeq: 9 })).toEqual({
      applied: false,
    });
    expect((await read()).content).toBe('with usage');
  });
});
