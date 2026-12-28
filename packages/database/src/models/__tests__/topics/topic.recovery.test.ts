// @vitest-environment node
import type { ChatTopicMetadata } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentOperations, messages, topics, users, workspaces } from '../../../schemas';
import { TopicModel } from '../../topic';

const db = await getTestDB();
const userId = 'recovery-user';
const id = 't-recovery';
const model = new TopicModel(db, userId);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const read = async () => (await db.select().from(topics).where(eq(topics.id, id)))[0];

const seed = async (metadata: ChatTopicMetadata = {}, minutes = 56) => {
  const at = ago(minutes);
  await db
    .insert(topics)
    .values({ createdAt: at, id, metadata, status: 'running', updatedAt: at, userId });
  await db.insert(messages).values([
    {
      content: 'Question',
      createdAt: ago(minutes + 1),
      id: 'user-message',
      role: 'user',
      topicId: id,
      updatedAt: ago(minutes + 1),
      userId,
    },
    {
      content: '...',
      createdAt: at,
      id: 'placeholder',
      metadata: { operationId: 'op_local' },
      role: 'assistant',
      topicId: id,
      updatedAt: at,
      userId,
    },
  ]);
};

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('Topic run recovery', () => {
  it('recovers an orphaned legacy placeholder exactly once without editing messages or unrelated metadata', async () => {
    const metadata = { runStartedAt: ago(56).toISOString() };
    await seed(metadata);
    const before = await db.select().from(messages);
    expect(await model.recoverStaleRun(id)).toMatchObject({ recovered: true, status: 'active' });
    expect(await model.recoverStaleRun(id)).toMatchObject({ recovered: false, status: 'active' });
    expect(await read()).toMatchObject({ metadata, status: 'active' });
    expect(await db.select().from(messages)).toEqual(before);
  });

  it('finds the pending assistant when a single insert timestamps both messages identically', async () => {
    await seed();
    const at = ago(15);
    await db.update(messages).set({ createdAt: at, updatedAt: at }).where(eq(messages.topicId, id));
    expect(await model.recoverStaleRun(id)).toMatchObject({ recovered: true, status: 'active' });
  });

  it('keeps a recent run, a recently updated message and an ambiguous legacy reply', async () => {
    await seed({}, 4);
    expect(await model.recoverStaleRun(id)).toBeNull();
    await db
      .update(topics)
      .set({ updatedAt: ago(56) })
      .where(eq(topics.id, id));
    expect(await model.recoverStaleRun(id)).toBeNull();
    await db
      .update(messages)
      .set({ content: 'Partial reply', updatedAt: ago(56) })
      .where(eq(messages.id, 'placeholder'));
    await db
      .update(messages)
      .set({ updatedAt: ago(57) })
      .where(eq(messages.id, 'user-message'));
    expect(await model.recoverStaleRun(id)).toBeNull();
    expect((await read()).status).toBe('running');
  });

  it('rejects a delayed start, approval or completion from a different tab', async () => {
    await seed();
    await model.update(id, { status: 'running' }, { clientRunId: 'current' });
    const current = await read();
    for (const status of ['running', 'waitingForHuman', 'unread', 'active'] as const) {
      expect(await model.update(id, { status }, { clientRunId: 'old' })).toEqual([]);
      expect(await read()).toEqual(current);
    }
    await model.update(id, { status: 'active' }, { clientRunId: 'current' });
    expect((await read()).status).toBe('active');
    expect(await model.update(id, { status: 'unread' }, { clientRunId: 'old' })).toEqual([]);
  });

  it('requires both the current client lease and an unsettled operation for a status write', async () => {
    await seed({
      clientRun: { heartbeatAt: ago(1).toISOString(), id: 'owner' },
      lastSettledOperationId: 'settled',
    });
    const resume = (clientRunId: string, runOperationId: string) =>
      model.update(id, { status: 'running' }, { clientRunId, runOperationId });
    const before = await read();

    expect(await resume('owner', 'settled')).toEqual([]);
    expect(await resume('other', 'live')).toEqual([]);
    expect(await read()).toEqual(before);
    expect(await resume('owner', 'live')).toHaveLength(1);
  });

  it('renews only the current client run without changing topic ordering or the run clock', async () => {
    await seed();
    await model.update(id, { status: 'running' }, { clientRunId: 'first' });
    await model.update(
      id,
      { status: 'running' },
      { clientRunId: 'second', previousClientRunId: 'first' },
    );
    const before = await read();
    expect(before.metadata?.clientRun?.id).toBe('second');
    expect(await model.heartbeatClientRun(id, 'first')).toBe(false);
    expect(await model.heartbeatClientRun(id, 'second')).toBe(true);
    const after = await read();
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(after.metadata?.runStartedAt).toEqual(before.metadata?.runStartedAt);
    await db
      .update(topics)
      .set({ updatedAt: ago(180) })
      .where(eq(topics.id, id));
    expect(await model.recoverStaleRun(id)).toBeNull();
    await model.update(id, { status: 'unread' });
    expect(await model.heartbeatClientRun(id, 'second')).toBe(false);
    expect(await model.recoverStaleRun(id)).toMatchObject({ recovered: false, status: 'unread' });
    expect((await read()).metadata?.clientRun).toBeUndefined();
  });

  it('recovers an interrupted client with partial content after its last heartbeat expires', async () => {
    await seed({ clientRun: { heartbeatAt: ago(6).toISOString(), id: 'current' } }, 7);
    await db
      .update(messages)
      .set({ content: 'Partial reply', updatedAt: ago(6) })
      .where(eq(messages.id, 'placeholder'));
    expect(await model.recoverStaleRun(id)).toMatchObject({ recovered: true, status: 'active' });
    expect((await read()).metadata?.clientRun).toBeUndefined();
  });

  it.each(['running', 'waiting_for_human', 'waiting_for_async_tool'] as const)(
    'applies the abandonment deadline to historical %s rows',
    async (status) => {
      await seed({ clientRun: { id: 'expired', heartbeatAt: ago(8).toISOString() } }, 9);
      await db.insert(agentOperations).values({
        id: 'old',
        createdAt: ago(1500),
        updatedAt: ago(1500),
        status,
        topicId: id,
        userId,
      });
      await model.recoverStaleRun(id);
      expect((await read()).status).toBe(status === 'running' ? 'active' : 'running');
    },
  );

  it.each([
    'running',
    'idle',
    'waiting_for_human',
    'waiting_for_async_tool',
    'waiting_for_client',
  ] as const)('protects a server operation in %s without a marker', async (status) => {
    await seed({}, 185);
    await db.insert(agentOperations).values({ id: 'server', status, topicId: id, userId });
    expect(await model.recoverStaleRun(id)).toBeNull();
    expect((await read()).status).toBe('running');
  });

  it('protects a task reservation, a live marker and a new turn that replaced an old one', async () => {
    await seed(
      { taskCallbackReservation: { reservedAt: new Date().toISOString(), messageId: 'task' } },
      185,
    );
    expect(await model.recoverStaleRun(id)).toBeNull();
    await db
      .update(topics)
      .set({
        metadata: {
          runningOperation: {
            operationId: 'op-live',
            startedAt: ago(1).toISOString(),
            assistantMessageId: 'msg',
          },
        },
        updatedAt: ago(185),
      })
      .where(eq(topics.id, id));
    expect(await model.recoverStaleRun(id)).toBeNull();
    await model.update(id, { status: 'running' }, { clientRunId: 'replacement' });
    expect(await model.recoverStaleRun(id)).toBeNull();
    expect((await read()).status).toBe('running');
  });

  it('honors a recent client heartbeat even when an old server marker remains', async () => {
    await seed(
      {
        clientRun: { heartbeatAt: ago(1).toISOString(), id: 'live-client' },
        runningOperation: { assistantMessageId: 'old-msg', operationId: 'dead-marker' },
      },
      185,
    );
    expect(await model.recoverStaleRun(id)).toBeNull();
    expect((await read()).status).toBe('running');
  });

  it.each([
    ['done', 185, true],
    ['running', 185, false],
    ['running', 1500, true],
    ['waiting_for_human', 1500, false],
    ['waiting_for_async_tool', 1500, false],
    [undefined, 185, false],
    [undefined, 1500, true],
  ] as const)('checks a child in %s after %i minutes', async (status, minutes, recover) => {
    const runningOperation = {
      assistantMessageId: 'parent-msg',
      childOperations: [{ assistantMessageId: 'child-msg', operationId: 'child' }],
      operationId: 'parent',
    };
    await seed({ runningOperation }, minutes);
    const timestamps = { createdAt: ago(minutes), updatedAt: ago(minutes) };
    await db.insert(agentOperations).values({
      ...timestamps,
      id: 'parent',
      status: 'done',
      topicId: id,
      userId,
    });
    if (status) {
      // A child can be identified by its marker even without a topic link.
      await db.insert(agentOperations).values({ ...timestamps, id: 'child', status, userId });
    }
    const result = await model.recoverStaleRun(id);
    if (recover) {
      expect(result).toEqual({ recovered: true, status: 'active' });
      expect((await read()).metadata).toMatchObject({
        lastSettledOperationId: 'parent',
        runningOperation: null,
      });
    } else {
      expect(result).toBeNull();
      expect(await read()).toMatchObject({ metadata: { runningOperation }, status: 'running' });
    }
  });

  it('retains the conservative fallback for a dead marker and records its settlement', async () => {
    await seed({ runningOperation: { operationId: 'old', assistantMessageId: 'msg' } }, 185);
    expect(await model.recoverStaleRun(id)).toMatchObject({ recovered: true, status: 'active' });
    expect((await read()).metadata).toMatchObject({
      lastSettledOperationId: 'old',
      runningOperation: null,
    });
  });

  it.each([5, 10])('recovers only at the %i-minute inactivity boundary', async (minutes) => {
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const clientRun = { heartbeatAt: new Date(start).toISOString(), id: 'client' };
    await seed(minutes === 5 ? { clientRun } : {}, 0);
    const deadline = start + minutes * 60_000;
    clock.mockReturnValue(deadline - 1);
    expect(await model.recoverStaleRun(id)).toBeNull();
    expect((await read()).status).toBe('running');
    clock.mockReturnValue(deadline);
    expect(await model.recoverStaleRun(id)).toMatchObject({ recovered: true, status: 'active' });
  });

  it('serializes concurrent sweeps and keeps the original topic timestamp', async () => {
    await seed();
    const before = await read();
    const results = await Promise.all([model.recoverStaleRun(id), model.recoverStaleRun(id)]);
    expect(results.filter((result) => result?.recovered)).toHaveLength(1);
    expect((await read()).updatedAt).toEqual(before.updatedAt);
  });

  it('keeps a workspace topic out of other members’ automatic recovery', async () => {
    const [workspace] = await db
      .insert(workspaces)
      .values({ name: 'Team', primaryOwnerId: userId, slug: 'topic-recovery-team' })
      .returning();
    await db
      .insert(topics)
      .values({ id, status: 'running', updatedAt: ago(180), userId, workspaceId: workspace.id });
    expect(await new TopicModel(db, 'teammate', workspace.id).recoverStaleRun(id)).toBeNull();
    expect(await model.recoverStaleRun(id)).toBeNull();
    expect((await read()).status).toBe('running');
    expect(await new TopicModel(db, userId, workspace.id).recoverStaleRun(id)).toMatchObject({
      recovered: true,
    });
  });

  it('never recovers another user, an approval or an archived topic', async () => {
    await seed({}, 185);
    expect(await new TopicModel(db, 'someone-else').recoverStaleRun(id)).toBeNull();
    expect((await read()).status).toBe('running');
    for (const status of ['waitingForHuman', 'completed', 'unread'] as const) {
      await db
        .update(topics)
        .set({ status, updatedAt: ago(185) })
        .where(eq(topics.id, id));
      expect(await model.recoverStaleRun(id)).toMatchObject({ recovered: false, status });
      expect((await read()).status).toBe(status);
    }
  });
});
