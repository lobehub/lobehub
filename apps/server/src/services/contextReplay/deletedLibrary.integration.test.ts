// @vitest-environment node
import { MessagesEngine, withContextReplays } from '@lobechat/context-engine';
import type { ContextReplaySnapshot, UIChatMessage } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';
import { agents, knowledgeBases, messages, topics, users } from '@/database/schemas';
import { MessageService } from '@/server/services/message';
import { redisService } from '@/server/services/redis';

import { deletedContextSources, loadContextReplays, revokedContextSources } from './index';

vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFullFileUrl = async (path: string) => path;
  },
}));

const db = await getTestDB();
const userId = 'deleted-library-user';
const otherId = 'deleted-library-other';
const agentId = 'deleted-library-agent';
const topicId = 'deleted-library-topic';
const own = 'deleted-library-own';
const closed = 'deleted-library-closed';
const ctx = { agentId, db, topicId, userId };
const libraries = new KnowledgeBaseModel(db, userId);
const id = (name: string) => `deleted-library-${name}`;

beforeEach(async () => {
  await db.delete(users).where(inArray(users.id, [userId, otherId]));
  await db.insert(users).values([{ id: userId }, { id: otherId }]);
  await db.insert(agents).values({ id: agentId, userId });
  await db.insert(topics).values({ id: topicId, userId });
  await db.insert(knowledgeBases).values([
    { id: own, name: 'Tea', userId },
    { id: closed, name: 'Coffee', userId: otherId },
  ]);
  await db.insert(messages).values(
    ['u1', 'a1', 'u2', 'a2'].map((name, index) => ({
      agentId,
      content: name,
      createdAt: new Date(1_772_600_000_000 + index * 1000),
      id: id(name),
      role: name.startsWith('u') ? 'user' : 'assistant',
      topicId,
      userId,
    })),
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(users).where(inArray(users.id, [userId, otherId]));
});

/** Holds snapshots the way Redis would, since a test has none. */
const store = (...snapshots: ContextReplaySnapshot[]) =>
  vi.spyOn(redisService.contextReplay, 'getMany').mockResolvedValue({
    snapshots: Object.fromEntries(snapshots.map((one) => [one.invocationId, one])),
    storeFailed: false,
  });
const snapshotOf = (name: string, library: string): ContextReplaySnapshot => ({
  changes: [
    {
      key: 'KnowledgeInjector',
      messages: [{ content: 'THE LIST', id: `list-${name}`, role: 'user' }],
      sourceIds: [`knowledgeBase:${library}`],
    },
  ],
  injectedSourcesOnly: true,
  invocationId: id(name),
  sessionKey: 'openai:gpt-4',
  sourceIds: [`knowledgeBase:${library}`],
  version: 1,
});

const call = (apiName: string) => ({
  apiName,
  arguments: '{}',
  id: 'call',
  identifier: 'builtin-knowledge-base',
  type: 'builtin' as const,
});
const conversation = (apiName: string) =>
  [
    { content: 'QUESTION', id: id('u1'), role: 'user' },
    { agentId, content: 'EARLIER ANSWER', id: id('a1'), role: 'assistant' },
    { content: 'DELETE IT', id: id('u2'), role: 'user' },
    { agentId, content: '', id: id('a2'), role: 'assistant', tools: [call(apiName)] },
    { content: 'RESULT', id: id('t2'), plugin: call(apiName), role: 'tool', tool_call_id: 'call' },
  ] as unknown as UIChatMessage[];

/** The next model call of the run: load the snapshots, build the prompt, check it again. */
const step = async (history: UIChatMessage[]) => {
  const { snapshots } = await loadContextReplays(
    ctx,
    history.map((message) => message.id),
  );
  const result = await new MessagesEngine({
    contextReplay: {
      actorId: agentId,
      findDeletedSources: (ids) => deletedContextSources(ctx, ids),
      invocationId: id('a3'),
      validateSources: (ids) => revokedContextSources(ctx, ids),
    },
    messages: withContextReplays(history, snapshots),
    model: 'gpt-4',
    provider: 'openai',
  }).process();
  const { sourceIds } = result.metadata.contextReplaySnapshot!;
  return {
    revokedBeforeDispatch: await revokedContextSources(ctx, sourceIds),
    text: JSON.stringify(result.messages),
  };
};

describe('a library whose row is gone', () => {
  it('is told apart from one that exists but is closed to the user', async () => {
    const sources = [`knowledgeBase:${own}`, `knowledgeBase:${closed}`];
    expect(await deletedContextSources(ctx, sources)).toEqual([]);
    expect(await revokedContextSources(ctx, sources)).toEqual([`knowledgeBase:${closed}`]);

    await libraries.delete(own);
    expect(await deletedContextSources(ctx, sources)).toEqual([`knowledgeBase:${own}`]);
    // Engines that do not ask which ones were deleted treat both alike.
    expect(await revokedContextSources(ctx, sources)).toEqual(sources);
  });

  it('says nothing about other kinds of sources', async () => {
    expect(
      await deletedContextSources(ctx, ['document:gone', 'file:gone', 'topic:gone', 'task:gone']),
    ).toEqual([]);
  });

  it('is not one in the trash', async () => {
    await db.update(knowledgeBases).set({ isDeleted: true }).where(eq(knowledgeBases.id, own));
    expect(await revokedContextSources(ctx, [`knowledgeBase:${own}`])).toHaveLength(1);
    expect(await deletedContextSources(ctx, [`knowledgeBase:${own}`])).toEqual([]);
  });

  it('is not assumed when the lookup fails', async () => {
    vi.spyOn(KnowledgeBaseModel, 'findExistingIds').mockRejectedValue(new Error('no connection'));
    await expect(deletedContextSources(ctx, [`knowledgeBase:${own}`])).rejects.toThrow(
      'no connection',
    );
  });

  it('keeps the conversation and the call that deleted it', async () => {
    store(snapshotOf('a1', own), snapshotOf('a2', own));
    await libraries.delete(own);
    const next = await step(conversation('deleteKnowledgeBase'));
    expect(next.text).toContain('EARLIER ANSWER');
    expect(next.text).toContain('RESULT');
    expect(next.text).not.toContain('THE LIST');
    expect(next.revokedBeforeDispatch).toEqual([]);
  });

  it('still drops the conversation that searched it', async () => {
    store(snapshotOf('a1', own), snapshotOf('a2', own));
    await libraries.delete(own);
    const next = await step(conversation('searchKnowledgeBase'));
    expect(next.text).toContain('DELETE IT');
    expect(next.text).not.toMatch(/EARLIER ANSWER|RESULT|THE LIST/);
  });

  it('still drops the conversation when the library is only closed', async () => {
    store(snapshotOf('a1', closed), snapshotOf('a2', closed));
    const next = await step(conversation('deleteKnowledgeBase'));
    expect(next.text).toContain('DELETE IT');
    expect(next.text).not.toMatch(/EARLIER ANSWER|RESULT|THE LIST/);
  });
});

describe('a summary of a conversation with a deleted library', () => {
  const service = new MessageService(db, userId);
  const compress = () =>
    service.createCompressionGroup(topicId, ['u1', 'a1', 'u2', 'a2'].map(id), { agentId, topicId });

  it('is made when no message can hold its text', async () => {
    store(snapshotOf('a1', own));
    await libraries.delete(own);
    await expect(compress()).resolves.toMatchObject({ messageGroupId: expect.any(String) });
  });

  it('is refused after a search', async () => {
    store(snapshotOf('a1', own));
    await libraries.delete(own);
    await db
      .update(messages)
      .set({ tools: [call('searchKnowledgeBase')] })
      .where(eq(messages.id, id('a1')));
    await expect(compress()).rejects.toThrow('Compression source access has been revoked');
  });

  it('is refused when the library is only closed', async () => {
    store(snapshotOf('a1', closed));
    await expect(compress()).rejects.toThrow('Compression source access has been revoked');
  });
});
