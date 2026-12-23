import './runtime.testHelper';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, threads, topics, users } from '@/database/schemas';
import { branchHead } from '@/database/utils/loopBranch';

import { loadSpine } from './loadSpine';
import { withLockedTurn, writeState } from './transaction';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';
import { pendingActions, threadProjection } from './views';

vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'context.v1',
      'trace.v1',
      'actions.v1',
      'tools.v1',
      'switch.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-thread-scope';
const topicId = 'tpc_loop_thread_scope';
const row = { topicId, userId, workspaceId: null };
const origin = 'msg_branch_origin',
  source = 'msg_branch_source',
  head = 'msg_branch_head';
const branch = 'th_loop_branch';
const sibling = 'th_loop_sibling';
const hidden = 'msg_branch_sibling';
const agentId = 'loop-thread-agent';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  'msg_thread_user',
  'msg_thread_reply',
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });
const selected = (id: string | null = branch, limit = 50, msg = head) =>
  loadSpine(
    { db, row: { ...row, threadId: id }, state: { historyCount: limit } },
    undefined,
    msg,
  ).then((rows) => rows.map((m) => m.id));

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
  await db.insert(topics).values({ id: topicId, userId, agentId, metadata: { harness: 'go-v1' } });
  await db.insert(threads).values([
    { ...row, id: branch, type: 'continuation', sourceMessageId: source },
    { ...row, id: sibling, type: 'isolation', sourceMessageId: source },
  ]);
  await db.insert(messages).values([
    { ...row, id: origin, role: 'user', content: 'original' },
    { ...row, id: source, role: 'assistant', content: 'selected', parentId: origin },
    { ...row, id: head, threadId: branch, role: 'user', content: 'next', parentId: source },
    { ...row, id: hidden, threadId: sibling, role: 'user', content: 'different branch' },
  ]);
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('selected legacy thread boundaries', () => {
  it('keeps the main branch and two simultaneous thread turns independent', async () => {
    const start = (id: string, parentMessageId: string, threadId?: string) =>
      send({
        appContext: { topicId, threadId },
        parentMessageId,
        commandId: 'cmd-' + id,
        clientIds: {
          topicId,
          userMessageId: 'msg_input_' + id,
          assistantMessageId: 'msg_output_' + id,
        },
      });
    const primary = await start('main', source);
    const [left, right] = await Promise.all([
      start('left', head, branch),
      start('right', hidden, sibling),
    ]);
    expect((await branchHead(db, row, topicId))?.activeTurnId).toBe(primary.operationId);
    expect((await branchHead(db, row, topicId, branch))?.activeTurnId).toBe(left.operationId);
    expect((await branchHead(db, row, topicId, sibling))?.activeTurnId).toBe(right.operationId);
    await expect(start('again', head, branch)).rejects.toThrow();
    const [active] = await db
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(eq(topics.id, topicId));
    expect(active.metadata?.runningOperation?.operationId).toBe(primary.operationId);
    expect(
      await threadProjection(db, deployment, { userId }, topicId, branch, right.operationId),
    ).toBeUndefined();
    // A wake or lease transfer advances the operation within this branch.
    await withLockedTurn(db, deployment, left.operationId, (turn) =>
      writeState(turn, { ...turn.state, generation: 3 }),
    );
    expect(
      await threadProjection(db, deployment, { userId }, topicId, branch, left.operationId),
    ).toMatchObject({
      marker: { generation: 3, threadId: branch, operationId: left.operationId, scope: 'thread' },
      scope: 'owner',
    });
    for (const [threadId, started] of [
      [branch, left],
      [sibling, right],
    ] as const) {
      expect(await pendingActions(db, deployment, { userId }, { topicId, threadId })).toMatchObject(
        {
          items: [],
          runningOperation: {
            agentId,
            topicId,
            threadId,
            operationId: started.operationId,
            assistantMessageId: started.assistantMessageId,
            engine: 'go-v1',
            generation: threadId === branch ? 3 : started.generation,
          },
        },
      );
      expect(
        await pendingActions(db, deployment, { userId: 'not-owner' }, { topicId, threadId }),
      ).toEqual({ items: [] });
    }
  });
  it('fences mismatched parents before reserving an operation and rechecks deletion at dispatch', async () => {
    await expect(send({ appContext: { topicId }, parentMessageId: hidden })).rejects.toThrow();
    await expect(
      send({ appContext: { topicId, threadId: branch }, parentMessageId: hidden }),
    ).rejects.toThrow();
    await expect(send({ appContext: { topicId, threadId: 'th_missing' } })).rejects.toThrow();
    const { acquired, request } = await fixture(false, {
      appContext: { topicId, threadId: branch },
      parentMessageId: source,
    });
    expect(acquired.messages.filter((m) => !m.id.startsWith('context:')).map((m) => m.id)).toEqual([
      origin,
      source,
      'msg_thread_user',
    ]);
    await db.update(threads).set({ isDeleted: true }).where(eq(threads.id, branch));
    await expect(store.dispatch(request)).rejects.toThrow();
  });
  it.each(['continuation', 'standalone', 'isolation', 'eval'] as const)(
    'honors %s for explicit and implicit source links',
    async (type) => {
      await db.update(threads).set({ type }).where(eq(threads.id, branch));
      const expected =
        type === 'continuation'
          ? [origin, source, head]
          : type === 'standalone'
            ? [source, head]
            : [head];
      expect(await selected()).toEqual(expected);
      // The setting counts what precedes the current message.
      expect(await selected(branch, 0)).toEqual([head]);
      await db.update(messages).set({ parentId: null }).where(eq(messages.id, head));
      expect(await selected()).toEqual(expected);
    },
  );
  it('rejects sibling heads and crossing through an unrelated parent', async () => {
    await expect(selected(null, 20, hidden)).rejects.toThrow();
    await expect(selected(branch, 20, hidden)).rejects.toThrow();
    await db.update(messages).set({ parentId: hidden }).where(eq(messages.id, head));
    await expect(selected()).rejects.toThrow();
    await db.update(messages).set({ parentId: origin }).where(eq(messages.id, head));
    await expect(selected()).rejects.toThrow();
  });
  it('stops nested continuations at the first standalone boundary and fails closed on deleted parents', async () => {
    await db.update(threads).set({ type: 'standalone' }).where(eq(threads.id, branch));
    await db
      .update(threads)
      .set({ type: 'continuation', sourceMessageId: head, parentThreadId: branch })
      .where(eq(threads.id, sibling));
    expect(await selected(sibling, 20, hidden)).toEqual([source, head, hidden]);
    await db.update(threads).set({ isDeleted: true }).where(eq(threads.id, branch));
    await expect(selected(sibling, 20, hidden)).rejects.toThrow();
    await expect(selected()).rejects.toThrow();
  });
});
