import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { messagePlugins, messages, topics, users } from '@/database/schemas';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { loadSpine } from './history';

const db = await getTestDB();
const userId = 'history-channel-user';
const topicId = 'tpc_loop_history';
const row = { userId, topicId, workspaceId: null };
const plan = create(PlanSchema, {
  generation: 3n,
  route: {
    provider: 'provider',
    model: 'logical',
    routeRef: 'same-channel',
    capabilities: ['tools', 'reasoning', 'signatures'],
  },
});
const assistant = 'msg_loop_history_call';
const resultA = 'msg_loop_history_tool_1';
const resultB = 'msg_loop_history_tool_2';
const head = 'msg_loop_history_head';
const origin = 'msg_loop_history_origin';
const turns = (historyCount: number) => ({ db, row, state: { historyCount } });
const raw = {
  metadata: { operationId: 'older', loopRoute: 'same-channel', future: { body: null } },
  reasoning: { content: 'private reasoning', signature: 'private signature' },
  tools: ['a', 'b'].map((id) => ({
    apiName: 'read',
    identifier: 'legacy',
    id,
    arguments: '{}',
    thoughtSignature: 'private ' + id,
    opaqueExtension: { value: null },
  })),
};

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ id: topicId, userId });
  await db.insert(messages).values([
    { ...row, id: origin, role: 'user', content: 'before window' },
    {
      ...row,
      id: assistant,
      role: 'assistant',
      parentId: origin,
      content: 'visible answer',
      provider: 'provider',
      ...raw,
    },
    { ...row, id: resultA, role: 'tool', parentId: assistant, content: '' },
    { ...row, id: resultB, role: 'tool', parentId: resultA, content: 'second result' },
    { ...row, id: head, role: 'user', parentId: resultB, content: 'current' },
    { ...row, id: 'msg_other_branch', role: 'tool', parentId: assistant, content: 'unrelated' },
  ]);
  await db.insert(messagePlugins).values([
    { id: resultA, userId, toolCallId: 'a' },
    { id: resultB, userId, toolCallId: 'b' },
    { id: 'msg_other_branch', userId, toolCallId: 'b' },
  ]);
});
afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('canonical history as complete exchanges', () => {
  it('extends a window only to the parent call, never to an identically named sibling or an earlier prompt', async () => {
    const read = await loadSpine(turns(2), plan, head);
    expect(read.map((m) => m.id)).toEqual([assistant, resultA, resultB, head]);
    expect(read[0].toolCalls.map((c) => c.id)).toEqual(['a', 'b']);
    expect(read[1]).toMatchObject({ role: 'tool', toolCallId: 'a', content: '' });
    expect(read[2]).toMatchObject({ role: 'tool', toolCallId: 'b', content: 'second result' });
    expect((await loadSpine(turns(1), plan, head)).map((m) => m.id)).toEqual([head]);
    expect(await loadSpine(turns(0), plan, head)).toEqual([]);
  });

  it.each([
    { label: 'no parent calls', tools: null },
    { label: 'only an out-of-window match', tools: raw.tools.slice(0, 1) },
  ])('keeps an orphan result inside the configured window with $label', async ({ tools }) => {
    await db.update(messages).set({ tools }).where(eq(messages.id, assistant));
    const read = await loadSpine(turns(2), plan, head);
    expect(read.map((m) => m.id)).toEqual([resultB, head]);
    expect(read[0]).toMatchObject({ role: 'tool', toolCallId: 'b', content: 'second result' });
    expect((await loadSpine(turns(4), plan, head)).map((m) => m.id)).toEqual([
      assistant,
      resultA,
      resultB,
      head,
    ]);
  });

  it('does not extend a broken result chain with more orphan rows', async () => {
    await db.update(messages).set({ parentId: null }).where(eq(messages.id, resultA));
    const read = await loadSpine(turns(2), plan, head);
    expect(read.map((m) => m.id)).toEqual([resultB, head]);
  });

  it('pairs an anonymous call with its anonymous result at the window boundary', async () => {
    await db
      .update(messages)
      .set({ tools: [raw.tools[0], { ...raw.tools[1], id: '' }] })
      .where(eq(messages.id, assistant));
    await db.update(messagePlugins).set({ toolCallId: '' }).where(eq(messagePlugins.id, resultB));
    const read = await loadSpine(turns(2), plan, head);
    expect(read.map((m) => m.id)).toEqual([assistant, resultA, resultB, head]);
  });

  it('keeps raw extension fields in storage and excludes private state from the next generation on the same channel', async () => {
    const read = await loadSpine(turns(4), plan, head);
    expect(read[0]).toMatchObject({
      id: assistant,
      content: 'visible answer',
      signature: '',
      reasoning: '',
    });
    expect(read[0].toolCalls.every((c) => !c.signature)).toBe(true);
    const [original] = await db
      .select({ metadata: messages.metadata, reasoning: messages.reasoning, tools: messages.tools })
      .from(messages)
      .where(eq(messages.id, assistant));
    expect(original).toEqual(raw);
  });
});
