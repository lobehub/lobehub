import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import type { ChatMethodOptions, ChatStreamPayload } from '@lobechat/model-runtime';
import { loopCompactionInputSchema } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { CompressionRepository } from '@/database/repositories/compression';
import {
  agentOperations,
  agents,
  messageGroups,
  messagePlugins,
  messages,
  threads,
  topics,
  users,
} from '@/database/schemas';
import { branchHead, initialBranch, writeBranch } from '@/database/utils/loopBranch';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { PreviewRequest } from '@/server/modules/AgentLoop/proto/loop_pb';
import { ContextEstimateSchema, RouteSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { compactContext, contextQuery, previewContext } from './previewContext';

const preview = vi.hoisted(() => vi.fn());
const chat = vi.hoisted(() =>
  vi.fn<(payload: ChatStreamPayload, options: ChatMethodOptions) => Promise<void>>(),
);
vi.mock('@/server/modules/ModelRuntime', async (original) => ({
  ...(await original<object>()),
  initModelRuntimeFromDB: vi.fn(async () => ({ chat })),
  resolveProviderResponseApiMode: vi.fn(async () => 'chatCompletion'),
}));
vi.mock('@lobechat/model-runtime', async (original) => ({
  ...(await original<object>()),
  consumeStreamUntilDone: vi.fn(),
}));
// The summary service signs file URLs. These conversations have none.
vi.mock('../file', () => ({ FileService: vi.fn() }));
vi.mock('./delivery', () => ({ contextService: () => ({ preview }) }));
vi.mock('./plan', () => ({
  version: () => 1n,
  resolveRoute: async (_db: unknown, _owner: unknown, provider: string, model: string) =>
    create(RouteSchema, {
      provider,
      model,
      capabilities: ['tools', 'text'],
    }),
}));
const db = await getTestDB();
const deployment = {} as LoopDeployment;
const caller = { userId: 'preview-user' };
const input = { agentId: 'preview-agent', model: 'target', provider: 'provider' };
const topicId = 'preview-topic';
function reply(request: PreviewRequest) {
  return create(ContextEstimateSchema, {
    generation: request.plan?.generation,
    historyRev: request.historyRev,
    operationId: request.operationId,
    model: request.plan?.route?.model,
    provider: request.plan?.route?.provider,
    unknown: request.unknown,
    input: 12n,
    budget: 20n,
    window: 32n,
    reserved: 12n,
  });
}
beforeEach(async () => {
  preview.mockReset().mockImplementation(reply);
  await db.insert(users).values({ id: caller.userId });
  await db.insert(agents).values({
    id: input.agentId,
    ...caller,
    chatConfig: { newTopicHarness: 'go-v1' },
    systemRole: 'private instruction',
  });
});
afterEach(async () => {
  await db.delete(users).where(eq(users.id, caller.userId));
});
describe('pre-send preview', () => {
  it.each(['call', 'result'])(
    'keeps a continuation at its exact %s source before and after its first turn',
    async (sourceMessageId) => {
      const threadId = 'selected-thread';
      const base = { ...caller, topicId };
      await db
        .insert(topics)
        .values({ ...caller, agentId: input.agentId, id: topicId, metadata: { harness: 'go-v1' } });
      await db.insert(messages).values([
        { ...base, id: 'root', role: 'user' },
        {
          ...base,
          id: 'call',
          role: 'assistant',
          parentId: 'root',
          tools: [
            { id: 'a', apiName: 'read', arguments: '{}', identifier: 'notes', type: 'builtin' },
            { id: 'b', apiName: 'read', arguments: '{}', identifier: 'notes', type: 'builtin' },
          ],
        },
        { ...base, id: 'result', role: 'tool', parentId: 'call', content: 'known' },
        { ...base, id: 'later', role: 'tool', parentId: 'call', content: 'outside the branch' },
      ]);
      await db.insert(messagePlugins).values([
        { ...caller, id: 'result', toolCallId: 'a' },
        { ...caller, id: 'later', toolCallId: 'b' },
      ]);
      await db
        .insert(threads)
        .values({ ...base, id: threadId, type: 'continuation', sourceMessageId });
      const read = async () => {
        await previewContext(db, deployment, caller, { ...input, topicId, threadId });
        // The messages engine answers a call without a result itself.
        const { messages: sent } = preview.mock.calls.at(-1)?.[0] as PreviewRequest;
        return sent.map((m) => m.id).filter((id) => !id.startsWith('context:'));
      };
      const prefix = sourceMessageId === 'call' ? ['root', 'call'] : ['root', 'call', 'result'];
      expect(await read()).toEqual(prefix);
      await db
        .insert(messages)
        .values({ ...base, threadId, id: 'next', role: 'user', parentId: sourceMessageId });
      expect(await read()).toEqual([...prefix, 'next']);
    },
  );

  it('previews the selected reply even when a newer sibling exists', async () => {
    const args = { ...input, topicId };
    await db
      .insert(topics)
      .values({ ...caller, agentId: input.agentId, id: topicId, metadata: { harness: 'go-v1' } });
    await db.insert(messages).values([
      {
        ...caller,
        topicId,
        id: 'root',
        role: 'user',
        content: 'question',
        metadata: { activeBranchIndex: 0 },
        createdAt: new Date(1000),
      },
      {
        ...caller,
        topicId,
        id: 'first',
        role: 'assistant',
        content: 'earlier',
        parentId: 'root',
        createdAt: new Date(2000),
      },
      {
        ...caller,
        topicId,
        id: 'newer',
        role: 'assistant',
        content: 'other branch',
        parentId: 'root',
        createdAt: new Date(3000),
      },
    ]);
    const selected = async (parentMessageId?: string) => {
      await previewContext(db, deployment, caller, { ...args, parentMessageId });
      return (preview.mock.calls.at(-1)![0] as PreviewRequest).messages.map((m) => m.id);
    };
    expect(await selected('first')).toEqual(['root', 'first']);
    expect(await selected('newer')).toEqual(['root', 'newer']);
    expect(await selected()).toEqual(['root', 'first']);
    expect(contextQuery.parse({ ...args, parentMessageId: 'first' }).parentMessageId).toBe('first');
    expect(contextQuery.safeParse({ ...input, parentMessageId: 'first' }).success).toBe(false);
  });

  it('rejects unknown, foreign, trashed or cross-thread preview anchors before projection', async () => {
    const args = { ...input, topicId };
    const other = 'other-topic',
      threadId = 'local-thread';
    await db.insert(topics).values(
      [topicId, other].map((id) => ({
        ...caller,
        id,
        agentId: input.agentId,
        metadata: { harness: 'go-v1' as const },
      })),
    );
    await db.insert(threads).values({ ...caller, topicId, id: threadId, type: 'isolation' });
    await db.insert(messages).values([
      { ...caller, topicId, id: 'visible', role: 'user' },
      { ...caller, topicId, id: 'gone', role: 'user', isDeleted: true },
      { ...caller, topicId, id: 'foreign-thread', threadId, role: 'user' },
      { ...caller, topicId: other, id: 'foreign', role: 'user' },
    ]);
    for (const parentMessageId of ['unknown', 'gone', 'foreign-thread', 'foreign']) {
      await expect(
        previewContext(db, deployment, caller, { ...args, parentMessageId }),
      ).rejects.toMatchObject({ code: Code.PermissionDenied });
      await expect(compactContext(db, caller, { ...args, parentMessageId })).rejects.toMatchObject({
        code: Code.PermissionDenied,
      });
    }
    expect(preview).not.toHaveBeenCalled();
  });

  it.each(['continuation', 'standalone', 'isolation'] as const)(
    'previews the %s source before and after its first message',
    async (type) => {
      const threadId = 'preview-new-thread';
      const sourceMessageId = 'preview-source';
      await db
        .insert(topics)
        .values({ ...caller, id: topicId, agentId: input.agentId, metadata: { harness: 'go-v1' } });
      await db.insert(threads).values({ ...caller, id: threadId, type, topicId, sourceMessageId });
      await db.insert(messages).values([
        { ...caller, topicId, id: 'preview-origin', role: 'user', content: 'origin' },
        {
          ...caller,
          topicId,
          id: sourceMessageId,
          role: 'assistant',
          content: 'source',
          parentId: 'preview-origin',
        },
      ]);
      const expected =
        type === 'continuation' ? ['origin', 'source'] : type === 'standalone' ? ['source'] : [];
      const read = async () => {
        await previewContext(db, deployment, caller, { ...input, topicId, threadId });
        return (preview.mock.calls.at(-1)![0] as PreviewRequest).messages.map((m) => m.content);
      };
      expect(await read()).toEqual(expected);
      await db.insert(messages).values({
        ...caller,
        topicId,
        threadId,
        id: 'preview-first',
        role: 'user',
        content: 'first',
      });
      expect(await read()).toEqual([...expected, 'first']);
    },
  );
  it('keeps the draft local and creates no operation, branch or message', async () => {
    expect(contextQuery.safeParse({ ...input, text: 'draft' }).success).toBe(false);
    expect(contextQuery.safeParse({ ...input, threadId: 'orphan' }).success).toBe(false);
    const result = await previewContext(db, deployment, caller, input);
    expect(result).toMatchObject({
      estimated: true,
      safetyMargin: 0,
      input: 12,
      remaining: 8,
      unknown: ['dynamic_tools'],
    });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(preview.mock.calls[0][0]).toMatchObject({
      messages: [],
      plan: { materials: [{ text: 'private instruction' }] },
    });
    expect(
      await db
        .select({ id: agentOperations.id })
        .from(agentOperations)
        .where(eq(agentOperations.userId, caller.userId)),
    ).toHaveLength(0);
    expect(await branchHead(db, caller, topicId)).toBeFalsy();
    expect(
      await db.select({ id: messages.id }).from(messages).where(eq(messages.userId, caller.userId)),
    ).toHaveLength(0);
  });
  it('requires the current binding and cannot read through an unrelated thread', async () => {
    await db.insert(topics).values({ ...caller, agentId: input.agentId, id: topicId });
    await expect(previewContext(db, deployment, { userId: 'other' }, input)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    await expect(
      previewContext(db, deployment, caller, { ...input, topicId }),
    ).rejects.toMatchObject({ code: Code.PermissionDenied });
    await db
      .update(topics)
      .set({ metadata: { harness: 'go-v1' } })
      .where(eq(topics.id, topicId));
    await expect(
      previewContext(db, deployment, caller, { ...input, topicId, threadId: 'wrong' }),
    ).rejects.toMatchObject({ code: Code.PermissionDenied });
    expect(preview).not.toHaveBeenCalled();
    await db.update(agents).set({ chatConfig: {} }).where(eq(agents.id, input.agentId));
    await db.insert(messages).values({
      ...caller,
      agentId: input.agentId,
      id: 'preview-user-message',
      topicId,
      role: 'user',
      content: 'private question',
    });
    await previewContext(db, deployment, caller, { ...input, topicId });
    expect(preview.mock.calls[0][0].messages).toMatchObject([{ content: 'private question' }]);
    await expect(previewContext(db, deployment, caller, input)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
  });
  it('invalidates a changed agent while the estimate is built', async () => {
    preview.mockImplementationOnce(async (request: PreviewRequest) => {
      await db
        .update(agents)
        .set({ updatedAt: new Date(Date.now() + 5000) })
        .where(eq(agents.id, input.agentId));
      return reply(request);
    });
    await expect(previewContext(db, deployment, caller, input)).rejects.toMatchObject({
      code: Code.Aborted,
    });
  });
});

describe('manual compaction', () => {
  const args = { ...input, topicId };
  const apply = (beforeMessageId?: string) =>
    compactContext(db, caller, { ...args, beforeMessageId });
  const groups = () => db.select().from(messageGroups).where(eq(messageGroups.topicId, topicId));
  const members = async () =>
    (
      await db
        .select({ group: messages.messageGroupId, id: messages.id })
        .from(messages)
        .where(eq(messages.topicId, topicId))
        .orderBy(messages.createdAt)
    ).flatMap((row) => (row.group ? [row.id] : []));
  beforeEach(async () => {
    chat.mockReset().mockImplementation(async (_, { callback }) => {
      await callback?.onText?.('WRITTEN BY THE MODEL');
      await callback?.onCompletion?.({ text: 'WRITTEN BY THE MODEL' });
    });
    await db
      .insert(topics)
      .values({ ...caller, id: topicId, agentId: input.agentId, metadata: { harness: 'go-v1' } });
    await db.insert(messages).values(
      ['old', 'reply', 'latest', 'tail'].map((id, i, ids) => ({
        ...caller,
        topicId,
        id,
        role: i % 2 ? 'assistant' : 'user',
        parentId: ids[i - 1],
        content: 'sensitive-' + id,
        createdAt: new Date(1700000000000 + i * 1000),
      })),
    );
  });
  it('folds only the rendered branch and keeps what follows the retry boundary', async () => {
    await db.insert(messages).values({
      ...caller,
      topicId,
      id: 'later-sibling',
      role: 'assistant',
      parentId: 'latest',
      content: 'ignore me',
      createdAt: new Date(),
    });
    const selected = loopCompactionInputSchema.parse({
      ...args,
      parentMessageId: 'tail',
      beforeMessageId: 'latest',
    });
    expect(await compactContext(db, caller, selected)).toEqual({ applied: true });
    expect(await members()).toEqual(['old', 'reply']);
    const [payload] = chat.mock.calls[0];
    expect(payload.model).toBe(input.model);
    expect(JSON.stringify(payload.messages)).toContain('sensitive-old');
    expect(JSON.stringify(payload.messages)).not.toContain('sensitive-latest');
  });

  it('writes nothing once the request was cancelled', async () => {
    const controller = new AbortController();
    const answer = chat.getMockImplementation()!;
    chat.mockImplementationOnce(async (...call) => {
      controller.abort();
      await answer(...call);
    });
    await expect(compactContext(db, caller, args, controller.signal)).rejects.toThrow();
    expect(await groups()).toEqual([]);
    expect(await members()).toEqual([]);
  });

  it('writes nothing if a message was corrected meanwhile', async () => {
    const answer = chat.getMockImplementation()!;
    chat.mockImplementationOnce(async (...call) => {
      await db.update(messages).set({ content: 'corrected' }).where(eq(messages.id, 'old'));
      await answer(...call);
    });
    await expect(apply()).rejects.toMatchObject({ code: Code.Aborted });
    expect(await groups()).toEqual([]);
    expect(await members()).toEqual([]);
  });

  it('writes a summary the next request starts with, and leaves the messages untouched', async () => {
    const history = () =>
      db
        .select({ content: messages.content, id: messages.id, updatedAt: messages.updatedAt })
        .from(messages)
        .where(eq(messages.topicId, topicId))
        .orderBy(messages.id);
    const original = await history();
    expect(await apply()).toEqual({ applied: true });
    expect(await groups()).toMatchObject([{ content: 'WRITTEN BY THE MODEL' }]);
    expect(await members()).toEqual(['old', 'reply', 'latest', 'tail']);
    expect((await history()).map(({ content, id }) => [id, content])).toEqual(
      original.map(({ content, id }) => [id, content]),
    );
    await db.insert(messages).values({
      ...caller,
      topicId,
      id: 'next',
      role: 'user',
      parentId: 'tail',
      content: 'new question',
      createdAt: new Date(),
    });
    await previewContext(db, deployment, caller, args);
    const { messages: sent } = preview.mock.calls.at(-1)![0] as PreviewRequest;
    expect(sent.map((item) => item.id)).toEqual([(await groups())[0].id, 'next']);
    expect(sent[0].content).toContain('WRITTEN BY THE MODEL');

    // A second run folds the previous summary into the new one.
    expect(await apply()).toEqual({ applied: true });
    expect(JSON.stringify(chat.mock.calls[1][0].messages)).toContain('WRITTEN BY THE MODEL');
    expect(await groups()).toHaveLength(1);
    expect(await members()).toEqual(['old', 'reply', 'latest', 'tail', 'next']);
  });

  it('has nothing to do once everything is folded, or before the first request', async () => {
    expect(await apply('old')).toEqual({ applied: false, reason: 'nothing_to_compact' });
    await apply();
    chat.mockClear();
    expect(await apply()).toEqual({ applied: false, reason: 'nothing_to_compact' });
    expect(chat).not.toHaveBeenCalled();
  });

  it('writes nothing when a turn starts while the model is answering', async () => {
    chat.mockImplementationOnce(async (_, { callback }) => {
      await writeBranch(db, caller, topicId, null, null, {
        ...initialBranch(),
        activeTurnId: 'running',
      });
      await callback?.onText?.('too late');
    });
    await expect(apply()).rejects.toMatchObject({ code: Code.Aborted });
    await expect(apply()).rejects.toMatchObject({ code: Code.Aborted });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(await groups()).toHaveLength(0);
  });

  it('writes nothing for a stale boundary, a failed request or an empty answer', async () => {
    await expect(apply('not-in-history')).rejects.toMatchObject({ code: Code.Aborted });
    await expect(apply('reply')).rejects.toMatchObject({ code: Code.Aborted });
    chat.mockRejectedValueOnce(new Error('unavailable'));
    await expect(apply()).rejects.toThrow('unavailable');
    chat.mockResolvedValueOnce();
    await expect(apply()).rejects.toMatchObject({ code: Code.Unavailable });
    expect(await groups()).toHaveLength(0);
    expect(await members()).toEqual([]);
  });

  it('blocks a stale legacy browser while preserving legacy compression on old topics', async () => {
    const legacy = () =>
      new CompressionRepository(db, caller.userId).createCompressionGroup({
        topicId,
        requireLegacyTopic: true,
        content: '...',
        messageIds: ['old', 'reply'],
        metadata: {
          compressedAt: new Date().toISOString(),
          compressionStrategy: 'summarize',
          originalMessageCount: 2,
          originalTokenCount: 800,
        },
      });
    await expect(legacy()).rejects.toMatchObject({ reason: 'unavailable' });
    await db.insert(topics).values({ ...caller, id: 'legacy', agentId: input.agentId });
    await db.update(messages).set({ topicId: 'legacy' }).where(eq(messages.topicId, topicId));
    await expect(
      new CompressionRepository(db, caller.userId).createCompressionGroup({
        topicId: 'legacy',
        requireLegacyTopic: true,
        content: '...',
        messageIds: ['old', 'reply'],
        metadata: {
          compressedAt: new Date().toISOString(),
          compressionStrategy: 'summarize',
          originalMessageCount: 2,
          originalTokenCount: 800,
        },
      }),
    ).resolves.toEqual(expect.any(String));
  });
});
