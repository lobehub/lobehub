import { randomUUID } from 'node:crypto';

import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { WorkspaceDeletionRepository } from '@/database/repositories/workspaceDeletion';
import {
  agentLoopActions as actions,
  agentLoopAdmissions as grants,
  agentLoopCleanup as jobs,
  agentLoopOutbox as outbox,
  agentLoopReceipts as receipts,
  agentLoopResultObjects as results,
  agentLoopTraceArchives as archives,
  agentOperations as ops,
  topics,
  users,
  workspaces,
} from '@/database/schemas';
import { FileS3 } from '@/server/modules/S3';

import { drainDeletedTurns } from './cleanup';
import { deliverExternalUsage } from './external/usage';
import { objectKey, type Store } from './resultObjects/codec';
import { drainResultObjects } from './resultObjects/maintenance';
import { archiveRoot, digest, type TraceObjects } from './traceArchive/codec';
import { drainArchives } from './traceArchive/export';

const mocks = vi.hoisted(() => ({ slot: vi.fn(), fee: vi.fn(), usage: vi.fn() }));
vi.mock('@/business/server/agent-run/runConcurrency', () => ({ releaseAgentRunSlot: mocks.slot }));
vi.mock('@/business/server/agent-run/runFee', () => ({ settleAgentRunFee: mocks.fee }));
vi.mock('@/business/server/agent-run/loopDelivery', () => ({
  deliverHeteroTurnUsage: mocks.usage,
}));

const db = await getTestDB();
const deploymentId = 'gc-' + randomUUID(),
  userId = 'member_ü"' + randomUUID(),
  ownerId = 'owner_' + randomUUID();
const workspaceId = 'ws_' + randomUUID(),
  turnId = 'op_go_' + randomUUID(),
  topicId = 'tpc_' + randomUUID();
const prefix = archiveRoot(JSON.stringify([workspaceId, userId]), turnId);
const files = new Set<string>();
const bucket = {
  listFileKeys: vi.fn(async (root: string, limit: number) =>
    [...files].filter((key) => key.startsWith(root)).slice(0, limit),
  ),
  deleteFile: vi.fn(async (key: string) => {
    files.delete(key);
  }),
  uploadBuffer: vi.fn(),
  getFileByteArray: vi.fn(),
  uploadStream: vi.fn(),
} as unknown as TraceObjects & Store;
const deployment = eq(jobs.deploymentId, deploymentId);
const pending = () => db.select().from(jobs).where(deployment);
const due = () =>
  db
    .update(jobs)
    .set({ nextAt: new Date(0) })
    .where(deployment);
const purgeWorkspace = () => new WorkspaceDeletionRepository(db, ownerId).delete(workspaceId);
const createdAt = new Date('2026-01-01T00:00:00.000Z');
const usage = {
  messageId: 'counter-1',
  subagent: false,
  provider: 'example',
  usage: { totalOutputTokens: 14 },
};
const report = async () => {
  const [event] = await db
    .insert(outbox)
    .values({
      turnId,
      deploymentId,
      eventId: 'external-usage:' + turnId,
      generation: 1,
      kind: 'external-usage',
      externalUsage: usage,
      acceptedSeq: 8,
      createdAt,
    })
    .returning({ id: outbox.id, acceptedSeq: outbox.acceptedSeq });
  return event;
};
async function admit(overrides: Record<string, unknown> = {}, personal = false) {
  await db.insert(ops).values({
    id: turnId,
    userId,
    workspaceId: personal ? null : workspaceId,
    topicId: personal ? topicId : null,
    processingTimeMs: 600,
    startedAt: createdAt,
    status: 'done',
    metadata: {
      loop: {
        deploymentId,
        epoch: 1,
        pending: false,
        phase: 'committed',
        tracePolicy: 'full',
        waitDurationMs: 100,
        contextJson: 'do not retain body',
        ...overrides,
      },
    },
  });
}
async function archive() {
  await db.insert(archives).values({
    deploymentId,
    operationId: turnId,
    epoch: 1,
    state: 'ready',
    expiresAt: new Date(Date.now() + 86400000),
  });
  const key = prefix + digest('trace') + '.zst';
  files.add(key);
  return key;
}
async function attachResult() {
  const id = 'act_' + randomUUID(),
    dispatchId = 'dispatch_' + randomUUID();
  await db.insert(actions).values({
    id,
    dispatchId,
    originTurn: turnId,
    ownerTurn: turnId,
    registrationId: id,
    registrationDigest: 'digest',
    proposal: 'private args',
    executor: 'device',
    waitInTurn: true,
    status: 'completed',
    version: 1,
    deadline: createdAt,
  });
  const [receipt] = await db
    .insert(receipts)
    .values({
      actionId: id,
      dispatchId,
      acceptedSeq: 2,
      digest: digest('result'),
      receiptId: id,
      receipt: 'private result',
    })
    .returning({ id: receipts.id });
  const [bound] = await db
    .insert(results)
    .values({
      receiptId: receipt.id,
      scope: digest('private scope'),
      deploymentId,
      digest: digest('result'),
      size: 6,
      readyAt: createdAt,
      nextAt: createdAt,
    })
    .returning();
  const key = objectKey(bound);
  files.add(key);
  return key;
}
beforeEach(async () => {
  vi.resetAllMocks();
  files.clear();
  await db.insert(users).values([{ id: ownerId }, { id: userId }]);
  await db.insert(workspaces).values({
    id: workspaceId,
    slug: 'gc-' + randomUUID(),
    name: 'fixture',
    primaryOwnerId: ownerId,
  });
  await db.insert(topics).values({ id: topicId, userId });
});
afterEach(async () => {
  await db.delete(ops).where(eq(ops.id, turnId));
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, ownerId));
  await db.delete(jobs).where(deployment);
  await db.delete(results).where(eq(results.deploymentId, deploymentId));
  await db.delete(grants).where(eq(grants.turnId, turnId));
});

describe('loop deletion obligations', () => {
  it.runIf(process.env.TEST_SERVER_DB === '1' && process.env.LOOP_TEST_LOCAL_S3 === '1')(
    'cleans a real local archive, a tool object and a late private upload after workspace deletion',
    async () => {
      for (const raw of [
        process.env.DATABASE_TEST_URL,
        process.env.S3_ENDPOINT,
        process.env.S3_INTERNAL_ENDPOINT,
      ]) {
        if (!raw || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(raw).hostname))
          throw new Error('Local test fixtures only');
      }
      await admit();
      const trace = await archive(),
        result = await attachResult(),
        late = prefix + 'snapshot-2.json.zst';
      const storage = new FileS3();
      const save = (key: string) =>
        storage.uploadBuffer(
          key,
          Buffer.from('private test'),
          'application/octet-stream',
          'private, no-store',
          { private: true, ifNoneMatch: '*' },
        );
      const has = async (key: string) => (await storage.listFileKeys(key, 1)).includes(key);
      try {
        await save(trace);
        await save(result);
        await purgeWorkspace();
        await drainDeletedTurns(db, deploymentId, 'trace', storage);
        expect(await has(trace)).toBe(false);
        await save(late);
        await drainResultObjects(db, deploymentId, storage, true);
        expect(await has(result)).toBe(true);
        await db.update(jobs).set({ recheckAt: createdAt, nextAt: createdAt }).where(deployment);
        await db
          .update(results)
          .set({ retireAt: createdAt, nextAt: createdAt })
          .where(eq(results.deploymentId, deploymentId));
        await drainDeletedTurns(db, deploymentId, 'trace', storage);
        await drainResultObjects(db, deploymentId, storage, true);
        expect(await has(late)).toBe(false);
        expect(await has(result)).toBe(false);
        expect(await pending()).toEqual([]);
      } finally {
        await Promise.all([trace, result, late].map((file) => storage.deleteFile(file)));
      }
    },
  );

  it('retires anonymous trace pages, retries failed storage and catches late writes after the workspace cascade', async () => {
    await admit();
    const first = await archive();
    const other =
      archiveRoot(JSON.stringify([workspaceId, ownerId]), turnId) + digest('trace') + '.zst';
    files.add(other);
    // Three siblings in the first failed batch can still land. Leave more
    // than one page for the successful retry.
    for (let n = 1; n <= 70; n++) files.add(prefix + 'snapshot-' + n + '.json.zst');
    await purgeWorkspace();
    const cleanup = await pending();
    expect(cleanup).toHaveLength(1);
    expect(cleanup[0]).toMatchObject({
      kind: 'trace',
      tracePrefix: prefix,
      turnId: null,
      userId: null,
      workspaceId: null,
      externalUsage: null,
    });
    expect(JSON.stringify(cleanup)).not.toContain('do not retain body');
    expect(await db.select({ id: ops.id }).from(ops).where(eq(ops.id, turnId))).toEqual([]);
    expect(
      await db
        .select({ id: archives.operationId })
        .from(archives)
        .where(eq(archives.operationId, turnId)),
    ).toEqual([]);
    const sweep = () => drainDeletedTurns(db, deploymentId, 'trace', bucket);
    await drainDeletedTurns(db, 'other', 'trace', bucket);
    expect(bucket.listFileKeys).not.toHaveBeenCalled();
    vi.mocked(bucket.deleteFile).mockRejectedValueOnce(new Error('storage unavailable'));
    await sweep();
    expect(files.has(first)).toBe(true);
    expect((await pending())[0].attempts).toBe(1);
    await due();
    expect(await sweep()).toBe(true);
    expect(await sweep()).toBe(false);
    expect(files).toEqual(new Set([other]));
    expect(await pending()).toHaveLength(1);
    files.add(first);
    await sweep();
    expect(files.has(first)).toBe(true);
    await db.update(jobs).set({ recheckAt: createdAt, nextAt: createdAt }).where(deployment);
    await sweep();
    expect(files).toEqual(new Set([other]));
    expect(await pending()).toEqual([]);
  });
  it('preserves the original usage key while deletion races delivery and independently retries settlement', async () => {
    await admit({ pending: true, billingReason: 'max_steps', slotMode: 'enforced' });
    const accepted = await report();
    await db.insert(grants).values({
      deploymentId,
      turnId,
      userId,
      digest: 'digest',
      holderId: 'pending_' + turnId,
      slotMode: 'enforced',
      holdRequested: true,
      phase: 'bound',
      retryAt: createdAt,
    });
    const started = Promise.withResolvers<void>(),
      delayed = Promise.withResolvers<void>();
    const recorded = new Set<string>();
    mocks.usage.mockImplementation(async (turn, data) => {
      recorded.add(JSON.stringify([turn, data.sourceSeq, data.occurredAt]));
      started.resolve();
      await delayed.promise;
    });
    const first = deliverExternalUsage(db, deploymentId, accepted);
    await started.promise;
    try {
      await purgeWorkspace();
    } finally {
      delayed.resolve();
    }
    await first;
    expect(
      await db.select({ id: grants.turnId }).from(grants).where(eq(grants.turnId, turnId)),
    ).toEqual([]);
    expect((await pending()).map((x) => x.kind).sort()).toEqual([
      'external-usage',
      'settle',
      'trace',
    ]);
    const settle = () => drainDeletedTurns(db, deploymentId, 'settle', bucket);
    mocks.fee.mockRejectedValueOnce(new Error('temporary accounting outage'));
    await settle();
    expect(mocks.slot).not.toHaveBeenCalled();
    expect(mocks.fee).toHaveBeenCalledWith({
      operationId: turnId,
      userId,
      durationMs: 500,
      reason: 'max_steps',
    });
    await due();
    await Promise.all([settle(), settle()]);
    expect(mocks.fee).toHaveBeenCalledTimes(2);
    mocks.usage.mockRejectedValueOnce(new Error('temporary delivery failure'));
    await drainDeletedTurns(db, deploymentId, 'external-usage', bucket);
    expect((await pending()).filter((job) => job.kind === 'external-usage')).toHaveLength(1);
    await due();
    await Promise.all(
      [1, 2].map(() => drainDeletedTurns(db, deploymentId, 'external-usage', bucket)),
    );
    expect(mocks.usage).toHaveBeenCalledTimes(3);
    expect(recorded.size).toBe(1);
    expect(mocks.usage).toHaveBeenCalledWith(
      { ...usage, operationId: turnId, userId, workspaceId },
      { sourceSeq: 8, occurredAt: createdAt },
    );
    expect(mocks.usage).toHaveBeenLastCalledWith(
      { ...usage, operationId: turnId, userId, workspaceId },
      { sourceSeq: 8, occurredAt: createdAt, retired: true },
    );
    expect((await pending()).map((job) => job.kind)).toEqual(['trace']);
    expect(JSON.stringify(await pending())).not.toContain(userId);
  });
  it('ignores acknowledged effects, excludes unrelated operations and rolls the cleanup back with its parent', async () => {
    await admit({ tracePolicy: 'off' });
    const accepted = await report();
    await deliverExternalUsage(db, deploymentId, accepted);
    await expect(
      db.transaction(async (tx) => {
        await tx.delete(ops).where(eq(ops.id, turnId));
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await pending()).toEqual([]);
    expect(await db.select({ id: ops.id }).from(ops).where(eq(ops.id, turnId))).toHaveLength(1);
    await purgeWorkspace();
    expect(await pending()).toEqual([]);
  });
  it('keeps legacy operations outside account retirement and workspace cleanup', async () => {
    await db.insert(ops).values({
      id: turnId,
      userId,
      workspaceId,
      status: 'done',
      metadata: { loop: { label: 'legacy' } },
    });
    await db.delete(users).where(eq(users.id, userId));
    const [op] = await db
      .select({ retired: ops.sourceDeletedAt })
      .from(ops)
      .where(eq(ops.id, turnId));
    expect(op.retired).toBeNull();
    await purgeWorkspace();
    expect(await pending()).toEqual([]);
  });
  it('drains only the next bounded batch when many operations are retired together', async () => {
    await db.insert(jobs).values(
      Array.from({ length: 9 }, (_, i) => ({
        deploymentId,
        kind: 'settle' as const,
        turnId: turnId + i,
        userId,
        reason: 'done',
      })),
    );
    const drain = () => drainDeletedTurns(db, deploymentId, 'settle', bucket);
    expect(await drain()).toBe(true);
    expect(mocks.fee).toHaveBeenCalledTimes(8);
    expect(await drain()).toBe(false);
    expect(await drain()).toBe(false);
    expect(mocks.fee).toHaveBeenCalledTimes(9);
  });
  it('closes the original slot and subtracts both completed and current waits for interrupted personal runs', async () => {
    await admit(
      {
        tracePolicy: 'off',
        pending: true,
        phase: 'parked',
        waitStartedAtMs: createdAt.getTime() + 850,
        slotMode: 'counted',
      },
      true,
    );
    await db.delete(ops).where(eq(ops.id, turnId));
    await drainDeletedTurns(db, deploymentId, 'settle', bucket);
    expect(mocks.slot).toHaveBeenCalledWith(userId, turnId);
    expect(mocks.fee).toHaveBeenCalledWith({
      operationId: turnId,
      userId,
      reason: 'interrupted',
      durationMs: 750,
    });
    expect(await pending()).toEqual([]);
  });
  it('retires owned copies on account removal while retaining audit and workspace history', async () => {
    await admit();
    const key = await archive();
    const result = await attachResult();
    await db.delete(users).where(eq(users.id, userId));
    const [op] = await db
      .select({ retired: ops.sourceDeletedAt })
      .from(ops)
      .where(eq(ops.id, turnId));
    expect(op.retired).toBeInstanceOf(Date);
    // Check immediate retirement against the database clock that stamped
    // it, then move the due job into the past for the host-clock sweep.
    const expired = await db
      .update(archives)
      .set({ expiresAt: createdAt })
      .where(and(eq(archives.operationId, turnId), sql`${archives.expiresAt} <= now()`))
      .returning({ id: archives.operationId });
    expect(expired).toEqual([{ id: turnId }]);
    await drainArchives(db, deploymentId, bucket);
    expect(files.has(key)).toBe(false);
    expect(files.has(result)).toBe(true);
    await drainResultObjects(db, deploymentId, bucket, true);
    const [removed] = await db
      .select({ receiptId: results.receiptId, retireAt: results.retireAt })
      .from(results)
      .where(eq(results.deploymentId, deploymentId));
    expect(removed).toMatchObject({ receiptId: null, retireAt: expect.any(Date) });
    await db
      .update(results)
      .set({ retireAt: createdAt, nextAt: createdAt })
      .where(eq(results.deploymentId, deploymentId));
    vi.mocked(bucket.deleteFile).mockRejectedValueOnce(new Error('retry'));
    await drainResultObjects(db, deploymentId, bucket, true);
    expect(files.has(result)).toBe(true);
    await db
      .update(results)
      .set({ nextAt: createdAt })
      .where(eq(results.deploymentId, deploymentId));
    await drainResultObjects(db, deploymentId, bucket, true);
    expect(files.size).toBe(0);
  });
  it('does not retire a restored source, but detaches its result on a permanent purge', async () => {
    await admit({}, true);
    await attachResult();
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
    await db.update(topics).set({ isDeleted: false }).where(eq(topics.id, topicId));
    const bound = async () =>
      db
        .select({ id: results.id })
        .from(results)
        .where(and(eq(results.deploymentId, deploymentId), sql`${results.receiptId} is not null`));
    expect(await bound()).toHaveLength(1);
    await db.delete(topics).where(eq(topics.id, topicId));
    expect(await bound()).toHaveLength(0);
  });
});
