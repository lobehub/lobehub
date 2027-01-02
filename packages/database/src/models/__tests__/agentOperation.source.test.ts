// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations as ops, agents, threads, topics, users } from '../../schemas';
import { AgentOperationModel } from '../agentOperation';

const db = await getTestDB();
const userId = 'operation-source-actor';
const model = new AgentOperationModel(db, userId);
const scope = {
  userId,
  topicId: 'op-source-topic',
  agentId: 'op-source-agent',
  threadId: 'op-source-thread',
};
const operation = { ...scope, id: 'op-source' };

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: scope.agentId, userId });
  await db.insert(topics).values({ id: scope.topicId, agentId: scope.agentId, userId });
  await db
    .insert(threads)
    .values({ id: scope.threadId, topicId: scope.topicId, userId, type: 'standalone' });
  await model.recordStart({ ...scope, operationId: operation.id });
  await model.recordCompletion(operation.id, { status: 'done' });
});

afterEach(async () => {
  await db.delete(ops).where(eq(ops.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

const makeGo = (metadata: Record<string, unknown> = {}) =>
  db
    .update(ops)
    .set({ metadata: { turn: metadata } })
    .where(eq(ops.id, operation.id));

describe('runs a creator can read', () => {
  for (const engine of ['legacy', 'Go']) {
    describe(engine, () => {
      beforeEach(async () => {
        if (engine === 'Go') await makeGo();
      });

      for (const [key, table] of [
        ['topicId', topics],
        ['threadId', threads],
        ['agentId', agents],
      ] as const)
        it(`keeps a run whose ${key} is in the trash or gone`, async () => {
          await db
            .update(table)
            .set({ deletedAt: new Date(), isDeleted: true })
            .where(eq(table.id, scope[key]));
          expect(await model.findOwnOperationById(operation.id)).toMatchObject({
            [key]: scope[key],
          });
          await db.delete(table).where(eq(table.id, scope[key]));
          expect(await model.findOwnOperationById(operation.id)).toMatchObject({ [key]: null });
          // Whoever read it before the deletion has to look again.
          expect(await model.stillReadable([operation])).toBe(false);
        });

      it('includes runs of a Channel', async () => {
        await db.update(topics).set({ trigger: 'channel' }).where(eq(topics.id, scope.topicId));
        expect(await model.listByTopic(scope.topicId)).toHaveLength(1);
        expect(await model.stillReadable([operation])).toBe(true);
      });

      it('leaves out runs of a share visitor', async () => {
        await db.insert(users).values({ id: 'op-source-visitor' });
        await db
          .update(topics)
          .set({ senderId: 'op-source-visitor' })
          .where(eq(topics.id, scope.topicId));
        expect(await model.findOwnOperationById(operation.id)).toBeNull();
        expect(await model.listByTopic(scope.topicId)).toEqual([]);
        await db.delete(users).where(eq(users.id, 'op-source-visitor'));
      });
    });
  }

  it('includes old runs that never had a topic', async () => {
    await db.insert(ops).values({ id: 'op-ambiguous', status: 'done', userId });
    expect((await model.findOwnOperationById('op-ambiguous'))?.id).toBe('op-ambiguous');
  });
});

describe('runs of the Go engine', () => {
  it('does not let legacy writers initialize, complete or replace an owned Go turn', async () => {
    const original = { turn: { deploymentId: 'local', phase: 'queued' } };
    await db
      .update(ops)
      .set({ metadata: original, status: 'idle' })
      .where(eq(ops.id, operation.id));
    const input = { ...scope, operationId: operation.id };
    await model.recordStart(input);
    await expect(model.recordStart({ ...input, requireReservation: true })).rejects.toThrow();
    expect(await model.mergeMetadata(operation.id, { turn: {} })).toBe(false);
    expect(await model.appendMetadataItem(operation.id, 'turn', {})).toBe(false);
    expect(await model.findById(operation.id)).toMatchObject({
      metadata: original,
      status: 'idle',
    });
    await db.update(ops).set({ status: 'done' }).where(eq(ops.id, operation.id));
    expect(
      await model.recordCompletion(operation.id, { status: 'done', llmCalls: 999 }),
    ).toBeUndefined();
    expect((await model.findById(operation.id))?.llmCalls).toBeNull();
  });

  it.each(['linked', 'reserved'])(
    'excludes %s Go rows from every legacy lease and wait transition',
    async (kind) => {
      const id =
        kind === 'linked' ? operation.id : 'op_1798459200000_agt_a_tpc_b_go_' + 'f'.repeat(32);
      const metadata = kind === 'linked' ? { turn: { deploymentId: 'local' } } : {};
      if (kind === 'reserved') {
        await expect(model.recordStart({ ...scope, operationId: id })).rejects.toThrow('Reserved');
        await db.insert(ops).values({ ...scope, id, status: 'running' });
      }
      const old = new Date(Date.now() - 3600_000);
      const update = async (status: typeof ops.$inferSelect.status) =>
        db.update(ops).set({ metadata, status, updatedAt: old }).where(eq(ops.id, id));
      await update('running');
      expect(await model.claimForAbandonment(id, 'stale')).toBe(false);
      expect(await model.settleStaleRunning(id, new Date())).toBe(false);
      expect(await model.touchRunning(id)).toBe(false);
      expect(await model.recordDispatchFailure(id, 'stale')).toBe(false);
      expect(await model.settleRunning(id, 'error')).toBe(false);
      expect(await model.revertClientWaitResume(id)).toBe(false);
      expect(await model.findById(id)).toMatchObject({
        status: 'running',
        updatedAt: old,
        metadata,
      });
      await update('waiting_for_human');
      expect(await model.findLatestParkedOperationId(scope.topicId)).toBeUndefined();
      expect(await model.settleLive(id, 'interrupted')).toBe(false);
      await update('waiting_for_async_tool');
      expect(await model.tryResumeFromAsyncTool(id)).toBe(false);
      await update('waiting_for_client');
      expect(await model.tryResumeFromClientWait(id)).toBe(false);
      expect(await model.settleClientWait(id)).toBe(false);
      expect(await model.listWaitingForClient()).toEqual([]);
      expect(await model.findById(id)).toMatchObject({ status: 'waiting_for_client', metadata });
    },
  );

  it('stay hidden after the topic of a share visitor is gone', async () => {
    expect(await model.stillReadable([operation])).toBe(true);
    expect(await new AgentOperationModel(db, 'another').stillReadable([operation])).toBe(false);
    await makeGo({ agentShare: {} });
    await db.delete(topics).where(eq(topics.id, scope.topicId));
    expect(await model.findOwnOperationById(operation.id)).toBeNull();
  });
});

describe('stillReadable with no sources', () => {
  it('reads an empty source list as readable without reading the table', async () => {
    expect(await model.stillReadable([])).toBe(true);
  });
});
