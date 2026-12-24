// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompressionGroupScopeError } from '@/database/repositories/compression';
import { agents, messageGroups, messages, threads, topics, users } from '@/database/schemas';
import { type BranchHead, initialBranch } from '@/database/utils/loopBranch';

import { MessageService } from '../index';

vi.mock('@/server/services/file', () => ({ FileService: vi.fn() }));

const db = await getTestDB();
const userId = 'go-compression-user';
const agentId = 'go-compression-agent';
const topicId = 'go-compression-topic';
const threadId = 'go-compression-thread';
const history = ['question', 'answer'];
const service = new MessageService(db, userId);

const setBranch = (branch: Partial<BranchHead>, table: typeof threads | typeof topics = topics) =>
  db
    .update(table)
    .set({ metadata: { harness: 'go-v1', loopBranch: { ...initialBranch(), ...branch } } as any })
    .where(eq(table.id, table === topics ? topicId : threadId));

const start = (scope: object = {}, ids = history) =>
  service.createCompressionGroup(topicId, ids, {
    agentId,
    requireIdleBranch: true,
    topicId,
    ...scope,
  });

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
  await db.insert(topics).values({ agentId, id: topicId, userId });
  await db
    .insert(threads)
    .values({ id: threadId, sourceMessageId: 'answer', topicId, type: 'standalone', userId });
  const row = (id: string, role: string, minute: number, inThread?: string) => ({
    agentId,
    content: `${id} `.repeat(400),
    createdAt: new Date(Date.UTC(2026, 0, 1, 10, minute)),
    id,
    role,
    threadId: inThread,
    topicId,
    // What a provider counted covers more than the text that is sent again.
    ...(role === 'assistant' && { metadata: { usage: { totalOutputTokens: 9_000_000 } } }),
    userId,
  });
  await db
    .insert(messages)
    .values([
      row('question', 'user', 0),
      row('answer', 'assistant', 1),
      row('later', 'user', 2),
      row('side', 'user', 3, threadId),
    ]);
});
afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('compacting a conversation of the Go engine', () => {
  it('reports what the summary replaced and how much smaller it is', async () => {
    await setBranch({ generation: 3, historyRev: 7 });
    const { messageGroupId } = await start();
    const first = await service.finalizeCompression(messageGroupId, 'short summary', {
      agentId,
      topicId,
    });
    expect(first).toMatchObject({ applied: true, messageCount: 2, messageGroupId });
    expect(first.tokensAfter).toBeGreaterThan(0);
    expect(first.tokensBefore).toBeGreaterThan(first.tokensAfter! * 50);
    expect(first.tokensBefore).toBeLessThan(10_000);

    const sources = { sourceGroupIds: [messageGroupId] };
    const merged = await start(sources, ['later']);
    const second = await service.finalizeCompression(merged.messageGroupId, 'merged summary', {
      agentId,
      topicId,
      ...sources,
    });
    // The new summary covers what the old one did, but only the old summary was still sent.
    expect(second.messageCount).toBe(3);
    expect(second.tokensBefore).toBeGreaterThan(first.tokensAfter!);
    expect(second.tokensBefore).toBeLessThan(first.tokensBefore!);
  });

  it('leaves the history of a running turn alone, and only that', async () => {
    await setBranch({ activeTurnId: 'op_go_running' });
    await expect(start()).rejects.toThrow(CompressionGroupScopeError);
    expect(await db.select().from(messageGroups)).toEqual([]);
    // A thread has turns of its own.
    await expect(start({ threadId }, ['side'])).resolves.toMatchObject({ success: true });

    await setBranch({ activeTurnId: null });
    await setBranch({ activeTurnId: 'op_go_thread' }, threads);
    await expect(start({ threadId }, ['side'])).rejects.toThrow();
    await expect(start()).resolves.toMatchObject({ success: true });
  });

  it('does not fold the conversation of somebody else', async () => {
    await setBranch({});
    const stranger = new MessageService(db, 'somebody-else');
    await expect(
      stranger.createCompressionGroup(topicId, [], { requireIdleBranch: true, topicId }),
    ).rejects.toThrow(CompressionGroupScopeError);
  });
});

describe('compacting a conversation of the previous engine', () => {
  it('answers only with the messages', async () => {
    const { messageGroupId } = await start();
    const result = await service.finalizeCompression(messageGroupId, 'short summary', {
      agentId,
      topicId,
    });
    expect(Object.keys(result).toSorted()).toEqual(['messages', 'success']);
  });

  it('does not ask for a branch of the conversation', async () => {
    // The thread belongs to another topic, which nothing refuses here.
    await db.insert(topics).values({ id: 'go-compression-other', userId });
    await db
      .update(threads)
      .set({ topicId: 'go-compression-other' })
      .where(eq(threads.id, threadId));
    await expect(start({ threadId }, ['side'])).resolves.toMatchObject({ success: true });
  });
});
