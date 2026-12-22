import { randomUUID } from 'node:crypto';

import { and, eq, isNull, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { requestTask } from '@/database/models/agentTurn/modelRequests';
import { WorkspaceDeletionRepository } from '@/database/repositories/workspaceDeletion';
import {
  agentLoopOutbox as jobs,
  agentOperations as ops,
  asyncTasks,
  topics,
  users,
  workspaces,
} from '@/database/schemas';
import { attachedOperationSource, sourceBinding } from '@/database/utils/operationSource';
import { FileS3 } from '@/server/modules/S3';

import { freezeSettlement } from './admission';
import { drainDeletedTurns, pruneDeliveries, pruneDetached } from './cleanup';
import { deliverExternalUsage } from './external/usage';
import { drainUsage } from './outbox';
import { archiveRoot, digest, type TraceObjects } from './traceArchive/codec';
import { trackPrefix } from './traceArchive/registry';
import { retireTraces } from './traceArchive/retirement';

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
} as unknown as TraceObjects;
const deployment = eq(jobs.deploymentId, deploymentId);
const pending = () =>
  db
    .select()
    .from(jobs)
    .where(and(deployment, isNull(jobs.ackAt)));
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
    .insert(jobs)
    .values({
      turnId,
      deploymentId,
      eventId: 'external-usage:' + turnId,
      generation: 1,
      kind: 'external-usage',
      externalUsage: usage,
      handoff: { kind: 'usage', userId, workspaceId },
      acceptedSeq: 8,
      createdAt,
    })
    .returning({ id: jobs.id, acceptedSeq: jobs.acceptedSeq });
  return event;
};
async function admit(overrides: Record<string, unknown> = {}, personal = false) {
  await db.insert(ops).values({
    id: turnId,
    userId,
    workspaceId: personal ? null : workspaceId,
    topicId: personal ? topicId : null,
    appContext: {
      sourceBinding: sourceBinding({
        userId,
        workspaceId: personal ? null : workspaceId,
        topicId: personal ? topicId : null,
      }),
    },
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
  await trackPrefix(db, deploymentId, turnId, prefix, new Date(Date.now() + 86400000));
  const key = prefix + digest('trace') + '.zst';
  files.add(key);
  return key;
}
async function bind(personal = false, id = turnId) {
  await db.insert(jobs).values({
    turnId: id,
    deploymentId,
    eventId: 'admit:' + id,
    kind: 'admission',
    generation: 0,
    acceptedSeq: 0,
    handoff: {
      kind: 'reservation',
      userId,
      digest: 'digest',
      holderId: 'pending_' + id,
      slotMode: personal ? 'counted' : 'exempt',
      holdRequested: personal,
      phase: 'bound',
    },
  });
}
const trace = (storage: TraceObjects = bucket) => retireTraces(db, deploymentId, storage);
const settle = () => drainDeletedTurns(db, deploymentId);
const deliver = () => drainUsage(db, deploymentId);
const finalSweep = async () => {
  await db
    .update(jobs)
    .set({ handoff: sql`jsonb_set(${jobs.handoff},'{recheckAt}','1'::jsonb)`, nextAt: new Date(1) })
    .where(and(deployment, eq(jobs.kind, 'purge')));
};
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
});
describe('deletion obligations independent of the operation lifetime', () => {
  it('keeps only an anonymous prefix, retries storage and fences a late PUT after cascade', async () => {
    await admit();
    await archive();
    for (let i = 0; i < 67; i++) files.add(prefix + digest(String(i)) + '.zst');
    const other =
      archiveRoot(JSON.stringify([workspaceId, ownerId]), turnId) + digest('other') + '.zst';
    files.add(other);
    await purgeWorkspace();
    await due();
    expect(JSON.stringify(await pending())).not.toContain(userId);
    await retireTraces(db, 'other', bucket);
    expect(files.size).toBe(69);
    vi.mocked(bucket.deleteFile).mockRejectedValueOnce(new Error('busy'));
    await trace();
    expect(await pending()).toHaveLength(1);
    await due();
    await trace();
    await due();
    await trace();
    expect([...files]).toEqual([other]);
    files.add(prefix + digest('late') + '.zst');
    await finalSweep();
    await trace();
    expect([...files]).toEqual([other]);
    expect(await pending()).toEqual([]);
  });
  it('preserves a failed usage delivery during workspace deletion and independently retries settlement', async () => {
    await admit({ pending: true });
    await bind();
    await freezeSettlement(db, turnId, 'max_steps', 500);
    const accepted = await report();
    const started = Promise.withResolvers<void>(),
      delayed = Promise.withResolvers<void>();
    mocks.usage.mockImplementationOnce(async () => {
      started.resolve();
      await delayed.promise;
      throw new Error('lost ACK');
    });
    const first = deliverExternalUsage(db, deploymentId, accepted);
    await started.promise;
    try {
      await purgeWorkspace();
    } finally {
      delayed.resolve();
    }
    await expect(first).rejects.toThrow('lost ACK');
    mocks.fee.mockRejectedValueOnce(new Error('outage'));
    await settle();
    expect(mocks.slot).not.toHaveBeenCalled();
    expect(mocks.fee).toHaveBeenCalledWith({
      userId,
      operationId: turnId,
      durationMs: 500,
      reason: 'max_steps',
    });
    await due();
    await Promise.all([settle(), settle(), deliver(), deliver()]);
    expect(mocks.fee).toHaveBeenCalledTimes(2);
    expect(mocks.usage).toHaveBeenCalledTimes(2);
    const payload = { ...usage, operationId: turnId, userId, workspaceId };
    expect(mocks.usage).toHaveBeenNthCalledWith(1, payload, {
      sourceSeq: 8,
      occurredAt: createdAt,
    });
    expect(mocks.usage).toHaveBeenNthCalledWith(2, payload, {
      sourceSeq: 8,
      occurredAt: createdAt,
      retired: true,
    });
    expect(await pending()).toEqual([]);
    const done = await db.select().from(jobs).where(deployment);
    expect(JSON.stringify(done)).not.toContain(userId);
    expect(JSON.stringify(done)).not.toContain(usage.messageId);
  });
  it('keeps an acknowledged delivery closed after deletion and rolls back the independent marker atomically', async () => {
    await admit();
    const event = await report();
    await deliverExternalUsage(db, deploymentId, event);
    await expect(
      db.transaction(async (tx) => {
        await trackPrefix(tx, deploymentId, turnId, prefix, new Date());
        await tx.delete(ops).where(eq(ops.id, turnId));
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await db.select().from(ops).where(eq(ops.id, turnId))).toHaveLength(1);
    await purgeWorkspace();
    await due();
    await deliver();
    expect(mocks.usage).toHaveBeenCalledTimes(1);
    expect(await pending()).toEqual([]);
    await db.update(jobs).set({ ackAt: createdAt }).where(deployment);
    await pruneDeliveries(db, deploymentId);
    expect(await db.select().from(jobs).where(deployment)).toEqual([]);
  });
  it('separates old audit rows and excludes still live owners from cleanup', async () => {
    await db.insert(ops).values({ id: turnId, userId, topicId, status: 'done' });
    await db.delete(users).where(eq(users.id, userId));
    await settle();
    await trace();
    expect(mocks.fee).not.toHaveBeenCalled();
    expect(await pending()).toEqual([]);
    expect(await db.select().from(ops).where(eq(ops.id, turnId))).toHaveLength(1);
  });
  it('claims one bounded batch of expired obligations without double charging', async () => {
    for (let i = 0; i < 11; i++) await bind(false, turnId + '-' + i);
    expect(await settle()).toBe(true);
    expect(mocks.fee).toHaveBeenCalledTimes(8);
    expect(await settle()).toBe(false);
    expect(mocks.fee).toHaveBeenCalledTimes(11);
    expect(await pending()).toEqual([]);
  });
  it.each(['active', 'resumed', 'delete-topic', 'cascade'])(
    'freezes billable runtime at the deletion boundary (%s)',
    async (mode) => {
      const personal = mode !== 'cascade';
      const resumed = mode === 'resumed';
      await admit(
        { phase: 'dispatched', pending: true, waitDurationMs: resumed ? 60_000 : 0 },
        personal,
      );
      await bind(personal);
      if (resumed) await freezeSettlement(db, turnId, 'interrupted', 1_000, true);
      await db
        .update(ops)
        .set({
          startedAt: sql`clock_timestamp() - ${resumed ? 100 : 40} * interval '1 second'`,
          processingTimeMs: null,
          status: 'idle',
        })
        .where(eq(ops.id, turnId));
      if (mode === 'cascade') await purgeWorkspace();
      else if (mode === 'delete-topic') await db.delete(topics).where(eq(topics.id, topicId));
      else await db.delete(ops).where(eq(ops.id, turnId));
      await due();
      await settle();
      expect(mocks.fee).toHaveBeenCalledTimes(1);
      const [receipt] = mocks.fee.mock.calls[0];
      expect(receipt).toMatchObject({ reason: 'interrupted', operationId: turnId, userId });
      expect(receipt.durationMs).toBeGreaterThanOrEqual(39_900);
      expect(receipt.durationMs).toBeLessThan(50_000);
    },
  );
  it('rolls back deletion evidence and preserves the earliest confirmed interruption', async () => {
    await admit({ phase: 'claimed', pending: true, waitDurationMs: 0 }, true);
    await bind(true);
    await db
      .update(ops)
      .set({ startedAt: sql`clock_timestamp() - interval '1 second'`, status: 'idle' })
      .where(eq(ops.id, turnId));
    await expect(
      db.transaction(async (tx) => {
        await tx.delete(ops).where(eq(ops.id, turnId));
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect((await pending())[0].handoff).not.toHaveProperty('detachedAt');
    await db.delete(topics).where(eq(topics.id, topicId));
    const detached = (await pending())[0].handoff;
    expect(detached).toMatchObject({ reason: 'interrupted', detachedAt: expect.any(String) });
    await db.update(ops).set({ startedAt: createdAt }).where(eq(ops.id, turnId));
    await db.delete(ops).where(eq(ops.id, turnId));
    expect((await pending())[0].handoff).toEqual(detached);
    await due();
    await settle();
    expect(mocks.fee.mock.calls[0][0].durationMs).toBeLessThan(30_000);
  });
  it('does not reuse a park receipt after a resumed operation loses its clock', async () => {
    await admit({ phase: 'dispatched', pending: true }, true);
    await bind(true);
    await freezeSettlement(db, turnId, 'interrupted', 75, true);
    await db.update(ops).set({ startedAt: null }).where(eq(ops.id, turnId));
    await db.delete(ops).where(eq(ops.id, turnId));
    await due();
    await settle();
    expect(mocks.fee).not.toHaveBeenCalled();
    expect((await pending())[0].handoff).toMatchObject({ lastError: 'TIMING_MISSING' });
  });
  it('keeps an unprovable fee pending instead of treating it as a zero duration', async () => {
    await bind(true);
    await settle();
    expect(mocks.fee).not.toHaveBeenCalled();
    expect(await pending()).toMatchObject([
      { handoff: { kind: 'reservation', lastError: 'TIMING_MISSING' } },
    ]);
  });
  it('releases the slot and preserves confirmed runtime excluding active and completed waits', async () => {
    await admit({ phase: 'parked', pending: true }, true);
    await bind(true);
    await freezeSettlement(db, turnId, 'interrupted', 750, true);
    await due();
    await settle();
    expect(mocks.fee).not.toHaveBeenCalled();
    await db.delete(ops).where(eq(ops.id, turnId));
    await due();
    await settle();
    expect(mocks.slot).toHaveBeenCalledWith(userId, turnId);
    expect(mocks.fee).toHaveBeenCalledWith({
      userId,
      operationId: turnId,
      durationMs: 750,
      reason: 'interrupted',
    });
    expect(await pending()).toEqual([]);
  });
  it('retires private objects on account removal even when the operation is retained for audit', async () => {
    await admit();
    const file = await archive();
    await db.delete(users).where(eq(users.id, userId));
    const [op] = await db
      .select({ live: attachedOperationSource() })
      .from(ops)
      .where(eq(ops.id, turnId));
    expect(op.live).toBe(false);
    await due();
    await trace();
    expect(files.has(file)).toBe(false);
  });
  it('retains drafts in trash, then prunes them on a permanent source purge', async () => {
    await admit({}, true);
    await db.insert(asyncTasks).values(
      requestTask(
        { userId },
        {
          turnId,
          attemptId: 'a',
          epoch: 1,
          model: 'm',
          provider: 'p',
          iterationNo: 1,
          requestKey: 'request',
          digest: 'digest',
          status: 'unknown',
        },
      ),
    );
    const tasks = () => db.select().from(asyncTasks).where(eq(asyncTasks.inferenceId, turnId));
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
    await pruneDetached(db);
    expect(await tasks()).toHaveLength(1);
    await db.update(topics).set({ isDeleted: false }).where(eq(topics.id, topicId));
    await pruneDetached(db);
    expect(await tasks()).toHaveLength(1);
    await db.delete(topics).where(eq(topics.id, topicId));
    await pruneDetached(db);
    expect(await tasks()).toHaveLength(0);
  });
  it.runIf(process.env.LOOP_TEST_LOCAL_S3 === '1')(
    'purges actual private objects and late writes using only the durable prefix',
    async () => {
      for (const key of ['S3_ENDPOINT', 'S3_INTERNAL_ENDPOINT', 'DATABASE_TEST_URL'])
        expect(['localhost', '127.0.0.1']).toContain(new URL(process.env[key]!).hostname);
      const store = new FileS3();
      await admit();
      const file = await archive();
      const upload = () =>
        store.uploadBuffer(file, Buffer.from('fixture'), 'application/zstd', 'private, no-store', {
          private: true,
        });
      await upload();
      await purgeWorkspace();
      await due();
      await trace(store);
      expect(await store.listFileKeys(prefix, 10)).toEqual([]);
      await upload();
      await finalSweep();
      await trace(store);
      expect(await store.listFileKeys(prefix, 10)).toEqual([]);
    },
  );
});
