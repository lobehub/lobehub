// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agents,
  files,
  messagePlugins,
  messages,
  messagesFiles,
  threads,
  topics,
  users,
  workspaces,
} from '../../../schemas';
import { registerGoEngine } from '../../../utils/agentEngine';
import { TopicRepository } from '../index';

const db = await getTestDB();
const owner = 'topic-history-owner';
const stranger = 'topic-history-stranger';
const actor = 'agt_history';
const topicId = 'tpc_history';
const workspaceId = 'ws_history';
const repo = new TopicRepository(db, owner);
const access = { userId: owner };
const intervention = {
  status: 'pending' as const,
  operationId: 'source',
  resolutionRequestId: 'old-action',
  resolving: true,
};

async function seed(isBound: boolean, defaultGo: boolean) {
  await db
    .insert(agents)
    .values({ id: actor, ...access, chatConfig: defaultGo ? { newTopicHarness: 'go-v1' } : {} });
  await db.insert(topics).values({
    id: topicId,
    agentId: actor,
    ...access,
    status: 'running',
    historySummary: 'old summary',
    metadata: {
      ...(isBound && { harness: 'go-v1' }),
      repos: ['scope/repo'],
      runningOperation: { assistantMessageId: 'answer', operationId: 'source' },
      lastSettledOperationId: 'before',
    },
  });
  const row = { ...access, topicId, agentId: actor };
  await db.insert(messages).values([
    { ...row, id: 'q', role: 'user', content: 'old question' },
    {
      ...row,
      id: 'call',
      role: 'assistant',
      parentId: 'q',
      tools: [{ id: '1', intervention }, { id: '2' }],
    },
    { ...row, id: 't1', role: 'tool', parentId: 'call', content: 'first' },
    { ...row, id: 't2', role: 'tool', parentId: 'call', content: 'second' },
    {
      ...row,
      id: 'answer',
      role: 'assistant',
      parentId: 't1',
      quotaId: 'q',
      traceId: 'old',
      observationId: 'old-observation',
      content: 'answer',
      metadata: { operationId: 'source', usage: { totalTokens: 17 } },
    },
    { ...row, id: 'next', role: 'user', parentId: 'answer', content: 'again' },
    { ...row, id: 'sibling', role: 'assistant', parentId: 'q', content: 'from another branch' },
  ]);
  await db.insert(messagePlugins).values([
    {
      ...access,
      id: 't1',
      toolCallId: '1',
      apiName: 'listSkills',
      state: { ok: true },
      intervention,
    },
    { ...access, id: 't2', toolCallId: '2', apiName: 'getSkill' },
  ]);
  await db.insert(files).values({
    ...access,
    id: 'file',
    fileType: 'text/plain',
    name: 'note.txt',
    size: 1,
    url: 'local/note.txt',
  });
  await db.insert(messagesFiles).values({ ...access, fileId: 'file', messageId: 'q' });
}

beforeEach(async () => {
  registerGoEngine(() => true);
  await db.insert(users).values([{ id: owner }, { id: stranger }]);
});
afterEach(async () => {
  registerGoEngine();
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.id, owner));
  await db.delete(users).where(eq(users.id, stranger));
});

describe('copying history for the Go engine', () => {
  it.each(['clone', 'fork', 'edit'] as const)(
    'starts %s with the bound engine and independent references',
    async (method) => {
      await seed(true, false);
      const result =
        method === 'edit'
          ? await repo.branchAtMessage(topicId, 'next', { content: 'corrected' })
          : await repo.duplicate(
              topicId,
              undefined,
              method === 'fork' ? { upToMessageId: 'next' } : undefined,
            );
      const topic = result!.topic;
      expect(topic.metadata?.harness).toBe('go-v1');
      expect(topic.metadata?.repos).toEqual(['scope/repo']);
      expect(topic.status).not.toBe('running');
      expect(topic.metadata?.runningOperation).toBeUndefined();
      expect(topic.metadata?.lastSettledOperationId).toBeUndefined();
      expect(topic.historySummary).toBeNull();
      const copied = await db.select().from(messages).where(eq(messages.topicId, topic.id));
      expect(copied).toHaveLength(method === 'clone' ? 7 : 6);
      const answer = copied.find((r) => r.content === 'answer')!;
      expect(answer.metadata).toEqual({ copied: true, usage: { totalTokens: 17 } });
      expect(answer.traceId).toBeNull();
      expect(answer.observationId).toBeNull();
      const source = copied.find((r) => r.content === 'old question')!;
      expect(answer.quotaId).toBe(source.id);
      const link = await db.query.messagesFiles.findFirst({
        where: eq(messagesFiles.messageId, source.id),
      });
      expect(link?.fileId).toBe('file');
      const call = copied.find((r) => r.tools)!;
      const first = copied.find((r) => r.content === 'first')!;
      const resultPlugin = await db.query.messagePlugins.findFirst({
        where: eq(messagePlugins.id, first.id),
      });
      expect(resultPlugin?.state).toEqual({ ok: true });
      expect(resultPlugin?.toolCallId).not.toBe('1');
      expect(resultPlugin?.intervention).toEqual({ status: 'aborted' });
      expect(call.tools).toMatchObject([
        { id: resultPlugin?.toolCallId, intervention: { status: 'aborted' } },
        {},
      ]);
      expect(JSON.stringify(call.tools)).not.toContain('old-action');
      await db.delete(topics).where(eq(topics.id, topicId));
      const surviving = await db.query.messages.findFirst({ where: eq(messages.id, answer.id) });
      expect(surviving?.quotaId).toBe(source.id);
      expect(
        await db.query.messagesFiles.findFirst({ where: eq(messagesFiles.messageId, source.id) }),
      ).toBeDefined();
    },
  );
  it('stops at the selected result even when tools run in parallel or form a chain', async () => {
    await seed(true, false);
    await db.insert(messages).values({
      ...access,
      topicId,
      id: 'serial',
      parentId: 't1',
      role: 'tool',
      content: 'later result',
    });

    const fork = await repo.duplicate(topicId, undefined, { upToMessageId: 't1' });
    expect(fork.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool']);
    const [question, call, result] = fork.messages;
    expect(call.parentId).toBe(question.id);
    expect(result).toMatchObject({ content: 'first', parentId: call.id });
    const plugin = await db.query.messagePlugins.findFirst({
      where: eq(messagePlugins.id, result.id),
    });
    expect(plugin?.toolCallId).toMatch(/^toolu_/);
    expect(call.tools).toMatchObject([{ id: plugin?.toolCallId }, {}]);
  });

  it.each(['clone', 'fork', 'edit'] as const)(
    'keeps a chained result tied to its original assistant in a %s',
    async (method) => {
      await seed(true, false);
      await db.update(messages).set({ parentId: 't1' }).where(eq(messages.id, 't2'));
      await db.update(messages).set({ parentId: 't2' }).where(eq(messages.id, 'answer'));
      const copy =
        method === 'edit'
          ? await repo.branchAtMessage(topicId, 'next', { content: 'corrected' })
          : await repo.duplicate(
              topicId,
              undefined,
              method === 'fork' ? { upToMessageId: 't2' } : undefined,
            );
      const copied = await db
        .select({
          id: messages.id,
          content: messages.content,
          parentId: messages.parentId,
          tools: messages.tools,
          toolCallId: messagePlugins.toolCallId,
        })
        .from(messages)
        .leftJoin(messagePlugins, eq(messages.id, messagePlugins.id))
        .where(eq(messages.topicId, copy!.topic.id));
      const call = copied.find((message) => message.tools)!;
      const first = copied.find((message) => message.content === 'first')!;
      const second = copied.find((message) => message.content === 'second')!;
      expect(second.parentId).toBe(first.id);
      expect(first.parentId).toBe(call.id);
      expect(call.tools).toMatchObject([{ id: first.toolCallId }, { id: second.toolCallId }]);
      expect(second.toolCallId).not.toBe('2');
      if (method === 'fork') expect(copied).toHaveLength(4);
    },
  );

  it.each(['fork', 'edit'] as const)(
    'excludes other threads, duplicate, and unrelated results from an earlier exchange in a %s',
    async (method) => {
      await seed(true, false);
      await db.insert(threads).values({
        ...access,
        topicId,
        type: 'continuation',
        sourceMessageId: 'call',
        id: 'thread',
      });
      const foreign = [
        { id: 'not-declared', toolCallId: 'other' },
        { id: 'from-thread', toolCallId: '2', threadId: 'thread' },
        { id: 'alternate', toolCallId: '1' },
      ];
      await db.insert(messages).values(
        foreign.map(({ id, threadId }) => ({
          ...access,
          topicId,
          threadId,
          id,
          parentId: 'call',
          role: 'tool',
          content: 'not selected',
        })),
      );
      await db
        .insert(messagePlugins)
        .values(foreign.map(({ id, toolCallId }) => ({ ...access, id, toolCallId })));
      const copy =
        method === 'edit'
          ? await repo.branchAtMessage(topicId, 'next', { content: 'corrected' })
          : await repo.duplicate(topicId, undefined, { upToMessageId: 'next' });
      const copied = await db
        .select({ content: messages.content, role: messages.role })
        .from(messages)
        .where(eq(messages.topicId, copy!.topic.id));
      expect(
        copied
          .filter(({ role }) => role === 'tool')
          .map(({ content }) => content)
          .sort(),
      ).toEqual(['first', 'second']);
    },
  );

  it.each([true, false])(
    'respects explicit result links (%s) when sibling call ids collide',
    async (explicit) => {
      await seed(true, false);
      if (explicit)
        await db
          .update(messages)
          .set({ tools: [{ id: '1' }, { id: '2', result_msg_id: 't2' }] })
          .where(eq(messages.id, 'call'));
      await db.insert(messages).values({
        ...access,
        topicId,
        id: 'conflict',
        role: 'tool',
        parentId: 'call',
        content: 'conflicting',
      });
      await db.insert(messagePlugins).values({ ...access, id: 'conflict', toolCallId: '2' });
      const copy = await repo.duplicate(topicId, undefined, { upToMessageId: 'next' });
      const results = copy.messages.filter((message) => message.role === 'tool');
      expect(results.map((message) => message.content).sort()).toEqual(
        explicit ? ['first', 'second'] : ['first'],
      );
      if (explicit)
        expect(copy.messages.find((message) => message.tools)?.tools).toMatchObject([
          {},
          { result_msg_id: results.find((message) => message.content === 'second')!.id },
        ]);
    },
  );

  it('stops at the continuation source even when another result is available in the parent thread', async () => {
    await seed(true, false);
    await db
      .insert(threads)
      .values({ ...access, topicId, type: 'continuation', sourceMessageId: 't1', id: 'thread' });
    await db.insert(messages).values({
      ...access,
      topicId,
      threadId: 'thread',
      id: 'follow-up',
      role: 'user',
      parentId: 't1',
      content: 'branch',
    });
    const fork = await repo.duplicate(topicId, undefined, { upToMessageId: 'follow-up' });
    expect(fork.messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'tool', 'user']);
    expect(fork.messages[2].content).toBe('first');
    const branch = await repo.branchAtMessage(topicId, 'follow-up', { content: 'edit' });
    const results = await db
      .select({ content: messages.content })
      .from(messages)
      .where(eq(messages.topicId, branch!.topic.id));
    expect(results.map(({ content }) => content)).not.toContain('second');
  });

  it('does not guess between unlinked legacy rows when there are more results than calls', async () => {
    await seed(true, false);
    await db.delete(messagePlugins).where(eq(messagePlugins.userId, owner));
    await db.insert(messages).values({
      ...access,
      topicId,
      id: 'unknown',
      role: 'tool',
      parentId: 'call',
      content: 'unknown',
    });
    const fork = await repo.duplicate(topicId, undefined, { upToMessageId: 'next' });
    expect(
      fork.messages.filter(({ role }) => role === 'tool').map(({ content }) => content),
    ).toEqual(['first']);
  });

  it('maps repeated call IDs to their own exchanges across a long chain', async () => {
    const rounds = Array.from({ length: 64 }, (_, n) => n);
    await db.insert(topics).values({ id: topicId, metadata: { harness: 'go-v1' }, ...access });
    const common = { topicId, ...access };
    await db.insert(messages).values(
      rounds.flatMap((n) => [
        {
          ...common,
          id: 'call' + n,
          role: 'assistant',
          tools: [{ id: 'a' }, { id: 'b' }],
          parentId: n === 0 ? null : 'b' + (n - 1),
        },
        { ...common, id: 'a' + n, role: 'tool', parentId: 'call' + n },
        { ...common, id: 'b' + n, role: 'tool', parentId: 'a' + n },
      ]),
    );
    await db
      .insert(messagePlugins)
      .values(
        rounds.flatMap((n) =>
          ['a', 'b'].map((toolCallId) => ({ ...access, id: toolCallId + n, toolCallId })),
        ),
      );
    const fork = await repo.duplicate(topicId, undefined, { upToMessageId: 'b' + rounds.at(-1) });
    const results = await db
      .select({ id: messages.id, parentId: messages.parentId, call: messagePlugins.toolCallId })
      .from(messages)
      .innerJoin(messagePlugins, eq(messages.id, messagePlugins.id))
      .where(eq(messages.topicId, fork.topic.id));
    expect(new Set(results.map(({ call }) => call)).size).toBe(rounds.length * 2);
    const child = new Map(results.map((row) => [row.parentId, row]));
    for (const assistant of fork.messages.filter((row) => row.role === 'assistant')) {
      const a = child.get(assistant.id)!;
      const b = child.get(a.id)!;
      expect(assistant.tools).toMatchObject([{ id: a.call }, { id: b.call }]);
    }
  });

  it.each([true, false])(
    'also applies the agent default (%s) to copies of unbound topics',
    async (enabled) => {
      await seed(false, enabled);
      const copy = await repo.duplicate(topicId, undefined, { followAgentEngine: true });
      const edit = await repo.branchAtMessage(topicId, 'next', {
        content: 'edited',
        followAgentEngine: true,
      });
      for (const created of [copy.topic, edit!.topic]) {
        expect(created.metadata?.harness).toBe(enabled ? 'go-v1' : undefined);
      }
      const source = await db.query.topics.findFirst({ where: eq(topics.id, topicId) });
      expect(source?.metadata?.harness).toBeUndefined();
      expect(source?.metadata?.runningOperation?.operationId).toBe('source');
    },
  );
  it('copies thread identities and attachments within scope without following external links', async () => {
    await seed(true, false);
    await db
      .insert(threads)
      .values({ ...access, topicId, type: 'continuation', sourceMessageId: 'q', id: 'thread' });
    await db.insert(messages).values({
      ...access,
      id: 'thread-reply',
      topicId,
      threadId: 'thread',
      role: 'assistant',
      content: 'inside thread',
    });
    await db.insert(files).values({
      id: 'other',
      userId: stranger,
      name: 'other.txt',
      fileType: 'text/plain',
      size: 1,
      url: 'other',
    });
    await db.insert(messagesFiles).values({ messageId: 'q', userId: stranger, fileId: 'other' });
    const copy = await repo.duplicate(topicId);
    const thread = await db.query.threads.findFirst({ where: eq(threads.topicId, copy.topic.id) });
    expect(thread?.id).not.toBe('thread');
    expect(thread?.sourceMessageId).toBe(
      copy.messages.find((m) => m.content === 'old question')!.id,
    );
    expect(copy.messages.find((m) => m.content === 'inside thread')?.threadId).toBe(thread!.id);
    expect(
      await db
        .select()
        .from(messagesFiles)
        .where(eq(messagesFiles.messageId, thread!.sourceMessageId!)),
    ).toHaveLength(1);
    await db.delete(topics).where(eq(topics.id, topicId));
    expect(
      await db.select().from(messages).where(eq(messages.topicId, copy.topic.id)),
    ).toHaveLength(8);
  });
  it('copies a thread that runs without the run that owns it', async () => {
    await seed(true, false);
    const loopBranch = {
      activeTurnId: 'op_1798459200000_agt_a_tpc_live_go_0123456789abcdef',
      generation: 3,
      historyRev: 5,
      id: 'branch',
      tailMessageId: 'q',
    };
    const thread = { ...access, topicId, type: 'isolation' as const };
    await db.insert(threads).values([
      {
        ...thread,
        id: 'running',
        metadata: {
          loopBranch,
          model: 'gpt-4o',
          operationId: 'op_1798459200000_agt_a_tpc_live_go_0123456789abcdef',
        },
        status: 'processing',
      },
      {
        ...thread,
        id: 'finished',
        metadata: {
          loopBranch,
          operationId: 'op_1798459200000_agt_a_tpc_past_go_0123456789abcdef',
        },
        status: 'completed',
      },
    ]);

    const copy = await repo.duplicate(topicId);

    const copies = await db.query.threads.findMany({ where: eq(threads.topicId, copy.topic.id) });
    expect(copies.map(({ metadata, status }) => ({ metadata, status }))).toEqual(
      expect.arrayContaining([
        { metadata: { model: 'gpt-4o' }, status: 'cancel' },
        {
          metadata: { operationId: 'op_1798459200000_agt_a_tpc_past_go_0123456789abcdef' },
          status: 'completed',
        },
      ]),
    );
    const source = await db.query.threads.findFirst({ where: eq(threads.id, 'running') });
    expect(source?.metadata?.loopBranch).toEqual(loopBranch);
  });
  it('does not copy visitor conversations or cross a workspace boundary', async () => {
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: 'history', name: 'History', primaryOwnerId: owner });
    await db.insert(topics).values([
      { ...access, id: 'visitor', trigger: 'share', senderId: stranger },
      { ...access, id: 'workspace', workspaceId },
    ]);
    for (const id of ['visitor', 'workspace']) {
      await expect(repo.duplicate(id)).rejects.toThrow('not found');
      expect(await repo.branchAtMessage(id, 'unknown', { content: '' })).toBeUndefined();
    }
    expect(
      (await new TopicRepository(db, owner, workspaceId).duplicate('workspace')).topic.workspaceId,
    ).toBe(workspaceId);
  });
});
