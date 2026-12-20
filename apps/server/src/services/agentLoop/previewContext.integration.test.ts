import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentLoopBranches,
  agentOperations,
  agents,
  messages,
  threads,
  topics,
  users,
} from '@/database/schemas';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { PreviewRequest } from '@/server/modules/AgentLoop/proto/loop_pb';
import { ContextEstimateSchema, RouteSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { contextQuery, previewContext } from './previewContext';

const preview = vi.hoisted(() => vi.fn());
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
    expect(
      await db
        .select({ id: agentLoopBranches.id })
        .from(agentLoopBranches)
        .where(eq(agentLoopBranches.topicId, topicId)),
    ).toHaveLength(0);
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
