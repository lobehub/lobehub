// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agentLoopCleanup as jobs,
  agentLoopTraceArchives as archives,
  agentOperations as ops,
  agents,
  threads,
  topics,
  users,
} from '../../schemas';
import { AgentOperationModel } from '../agentOperation';

const db = await getTestDB();
const deploymentId = 'op-source-test';
const userId = 'operation-source-actor';
const model = new AgentOperationModel(db, userId);
const scope = {
  userId,
  topicId: 'op-source-topic',
  agentId: 'op-source-agent',
  threadId: 'op-source-thread',
};
const operation = { ...scope, id: 'op-source', status: 'done' as const };

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: scope.agentId, userId });
  await db.insert(topics).values({ id: scope.topicId, agentId: scope.agentId, userId });
  await db
    .insert(threads)
    .values({ id: scope.threadId, topicId: scope.topicId, userId, type: 'standalone' });
  await db.insert(ops).values(operation);
  await db.insert(archives).values({
    operationId: operation.id,
    deploymentId,
    epoch: 1,
    state: 'ready',
    expiresAt: new Date(Date.now() + 86_400_000),
  });
});

afterEach(async () => {
  await db.delete(ops).where(eq(ops.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(jobs).where(eq(jobs.deploymentId, deploymentId));
});

describe('operation source lifetime', () => {
  const source = () =>
    db
      .select()
      .from(ops)
      .where(eq(ops.id, operation.id))
      .then(([row]) => row);
  const expiration = async () => {
    const [row] = await db.select().from(archives).where(eq(archives.operationId, operation.id));
    return row?.expiresAt;
  };
  for (const [key, table] of [
    ['topicId', topics],
    ['threadId', threads],
    ['agentId', agents],
  ] as const) {
    it(`retires a purged ${key} without losing accounting or accepting late runtime updates`, async () => {
      await db.delete(table).where(eq(table.id, scope[key]));
      expect(await source()).toMatchObject({
        [key]: null,
        sourceDeletedAt: expect.any(Date),
        status: 'done',
      });
      expect((await expiration())!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
      await db
        .update(ops)
        .set({ metadata: { loop: { epoch: 2 } } })
        .where(eq(ops.id, operation.id));
      expect(await model.findOwnOperationById(operation.id)).toBeNull();
      await db.delete(ops).where(eq(ops.id, operation.id));
      expect(await source()).toBeUndefined();
      expect(await expiration()).toBeUndefined();
    });
    it(`honors trash and restoration on ${key} without expiring the archive`, async () => {
      const live = await expiration();
      await db
        .update(table)
        .set({ isDeleted: true, deletedAt: new Date() })
        .where(eq(table.id, scope[key]));
      expect(await model.findOwnOperationById(operation.id)).toBeNull();
      expect(await model.listByTopic(scope.topicId)).toEqual([]);
      expect(await expiration()).toEqual(live);
      await db
        .update(table)
        .set({ isDeleted: null, deletedAt: null })
        .where(eq(table.id, scope[key]));
      expect((await model.findOwnOperationById(operation.id))?.id).toBe(operation.id);
    });
  }

  it('never extends an archive already expired at source removal', async () => {
    const expired = new Date(Date.now() - 60_000);
    await db
      .update(archives)
      .set({ expiresAt: expired })
      .where(eq(archives.operationId, operation.id));
    await db.delete(topics).where(eq(topics.id, scope.topicId));
    expect(await expiration()).toEqual(expired);
  });

  it('expires detached archives when their owner disappears even if loop metadata is absent', async () => {
    await db
      .update(ops)
      .set({ agentId: null, threadId: null, topicId: null })
      .where(eq(ops.id, operation.id));
    await db.delete(users).where(eq(users.id, userId));
    expect((await source()).sourceDeletedAt).toBeInstanceOf(Date);
    expect((await expiration())!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('recovers the archive deployment from its index on hard delete without loop metadata', async () => {
    await db.delete(ops).where(eq(ops.id, operation.id));
    expect(await expiration()).toBeUndefined();
    const cleanup = await db.select().from(jobs).where(eq(jobs.deploymentId, deploymentId));
    expect(cleanup).toMatchObject([
      {
        kind: 'trace',
        recheckAt: expect.any(Date),
        tracePrefix: expect.stringMatching(/^agent-traces\/v1\/[a-f0-9]{64}\/[a-f0-9]{64}\/$/),
        turnId: null,
        userId: null,
        workspaceId: null,
      },
    ]);
  });

  it('keeps legitimate detachment and legacy topicless runs readable', async () => {
    const live = await expiration();
    await db
      .update(ops)
      .set({ agentId: null, threadId: null, topicId: null })
      .where(eq(ops.id, operation.id));
    await db.delete(agents).where(eq(agents.id, scope.agentId));
    expect((await model.findOwnOperationById(operation.id))?.sourceDeletedAt).toBeNull();
    expect(await expiration()).toEqual(live);
    await db.insert(ops).values({ id: 'op-legacy', userId, status: 'done' });
    expect((await model.findOwnOperationById('op-legacy'))?.id).toBe('op-legacy');
  });

  it('rechecks bindings without reading the full operation or crossing owners', async () => {
    expect(await model.stillReadable([operation])).toBe(true);
    expect(await new AgentOperationModel(db, 'another').stillReadable([operation])).toBe(false);
    await db.update(ops).set({ threadId: null }).where(eq(ops.id, operation.id));
    expect(await model.stillReadable([operation])).toBe(false);
    expect(await model.stillReadable([{ ...operation, threadId: null }])).toBe(true);
    await db
      .update(ops)
      .set({ metadata: { loop: { accessRevoked: true } } })
      .where(eq(ops.id, operation.id));
    expect(await model.stillReadable([{ ...operation, threadId: null }])).toBe(false);
    expect(await model.listByTopic(scope.topicId)).toEqual([]);
  });

  it('hides Channel execution contexts and visitor metadata even after an ordinary unlink', async () => {
    await db.update(topics).set({ trigger: 'channel' }).where(eq(topics.id, scope.topicId));
    expect(await model.stillReadable([operation])).toBe(false);
    await db
      .update(ops)
      .set({ topicId: null, threadId: null, metadata: { loop: { agentShare: {} } } })
      .where(eq(ops.id, operation.id));
    expect(await model.findOwnOperationById(operation.id)).toBeNull();
  });

  it('retires only affected operations on bulk deletion', async () => {
    await db
      .insert(ops)
      .values(Array.from({ length: 50 }, (_, index) => ({ ...operation, id: `op-many-${index}` })));
    await db.insert(ops).values({ id: 'op-kept', userId, status: 'done' });
    await db.delete(topics).where(eq(topics.id, scope.topicId));
    const rows = await db.select().from(ops).where(eq(ops.userId, userId));
    expect(rows.filter((row) => row.sourceDeletedAt === null).map((row) => row.id)).toEqual([
      'op-kept',
    ]);
    expect(rows).toHaveLength(52);
  });
});
