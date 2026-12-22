import { create, toBinary } from '@bufbuild/protobuf';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { modelRequests } from '@/database/models/agentTurn/modelRequests';
import { agentLoopOutbox, agentOperations, agents, messages, users } from '@/database/schemas';
import { branchHead } from '@/database/utils/loopBranch';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import {
  type AcquireResponse,
  CommitRequestSchema,
  ModelResultSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import {
  RecoveryObjectRefSchema,
  RecoveryObjectSchema,
} from '@/server/modules/AgentLoop/proto/recovery_pb';
import { FileS3 } from '@/server/modules/S3';

import { clearDeliveries } from './delivery.testHelper';
import { submitCommand } from './inbox';
import { sharedLeaseMs } from './leaseTransfer';
import { fetchSnapshot, storeSnapshot } from './recoveryObjects';
import { deleteSnapshot, snapshotKey } from './snapshotRegistry';
import { sha256 } from './state';
import { withLockedTurn, writeState } from './transaction';
import { acquireRequest, createAdmissionFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
  renewAgentRunSlot: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  holdAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
  releaseAgentRunFee: vi.fn(),
  settleAgentRunFee: vi.fn(),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () => workerProfile(acquireRequest('one').capabilities)),
}));

const db = await getTestDB();
const userId = 'lease-actor';
const agentId = 'lease-agent';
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
  'tpc_lease',
  'msg_lease_user',
  'msg_lease_assistant',
);
let id: string;
beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
  id = (await send()).operationId;
});
afterEach(async () => {
  await clearDeliveries(db, userId);
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

function claim(generation: number, checkpointStoreId = 'test') {
  const request = acquireRequest(id, BigInt(generation));
  request.workerId = 'worker-' + generation;
  request.checkpointStoreId = checkpointStoreId;
  request.capabilities.push('checkpoint.redis.v1');
  return request;
}

const expire = async () =>
  withLockedTurn(db, deployment, id, (turn) =>
    writeState(turn, { ...turn.state, leaseUntilMs: Date.now() - 2000 }),
  );
const state = async () => withLockedTurn(db, deployment, id, async (turn) => turn.state);
const pending = async (kind: 'resume' | 'watch' | 'snapshot') =>
  db
    .select()
    .from(agentLoopOutbox)
    .where(
      and(
        eq(agentLoopOutbox.turnId, id),
        eq(agentLoopOutbox.kind, kind),
        isNull(agentLoopOutbox.ackAt),
      ),
    );
function sync(input: AcquireResponse, recovered?: boolean, priorEpoch = 1n, traceSeq = 0n) {
  return create(SyncRequestSchema, {
    turnId: id,
    epoch: input.epoch,
    workerId: 'worker-' + input.plan!.generation,
    lastApplied: 1n,
    historyRev: input.historyRev,
    versions: input.plan!.versions,
    transfer: recovered === undefined ? undefined : { priorEpoch, recovered, traceSeq },
  });
}
function reserve(input: AcquireResponse) {
  return store.dispatch(
    create(StreamModelRequestSchema, {
      turnId: id,
      epoch: input.epoch,
      attemptId: 'a1',
      requestKey: 'r1',
      messages: input.messages,
      model: input.model,
      provider: input.provider,
      plan: input.plan,
      planDigest: 'd1',
      iterationNo: 1,
    }),
  );
}
function interrupt(input: AcquireResponse, outputText = '') {
  const result = create(ModelResultSchema, {
    finishReason: 'interrupted',
    errorMessage: 'checkpoint missing',
    outputText,
  });
  return store.commit(
    create(CommitRequestSchema, {
      turnId: id,
      epoch: input.epoch,
      historyRev: input.historyRev,
      seenSeq: 1n,
      commitId: 'fail',
      digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
      delta: { case: 'result', value: result },
    }),
  );
}

describe('lease ownership across worker processes', () => {
  it('rejects incompatible stores, retries one owner and renews its scheduled deadline', async () => {
    await expect(store.acquire(claim(1, 'other'))).rejects.toThrow('STALE_EPOCH');
    const missing = acquireRequest(id);
    missing.checkpointStoreId = 'test';
    await expect(store.acquire(missing)).rejects.toThrow('STALE_EPOCH');
    const first = await store.acquire(claim(1));
    expect(first.plan!.leaseUntilMs).toBeLessThanOrEqual(BigInt(Date.now() + sharedLeaseMs));
    expect((await store.acquire(claim(1))).epoch).toBe(first.epoch);
    await expect(store.acquire(claim(1, ''))).rejects.toThrow('STALE_EPOCH');
    expect(await store.expire(id, 1)).toBe(false);
    await withLockedTurn(db, deployment, id, (turn) =>
      writeState(turn, { ...turn.state, leaseUntilMs: Date.now() + 10_000 }),
    );
    const renewed = await store.sync(sync(first));
    expect(Number(renewed.leaseUntilMs)).toBeGreaterThan(Date.now() + 90_000);
    expect((await pending('watch')).map((w) => w.nextAt.getTime())).toEqual([
      Number(renewed.leaseUntilMs),
    ]);
    await interrupt(first);
    expect(await pending('watch')).toHaveLength(0);
  });
  it('grants a single new generation to concurrent sweepers and fences all effects until import', async () => {
    const first = await store.acquire(claim(1));
    await expire();
    await Promise.all([store.expire(id, 1), store.expire(id, 1)]);
    expect((await pending('resume')).map((w) => w.generation)).toEqual([2]);
    await expect(reserve(first)).rejects.toThrow('STALE_EPOCH');
    await expect(store.acquire(claim(2, ''))).rejects.toThrow('STALE_EPOCH');
    const next = await store.acquire(claim(2));
    expect(next.epoch).toBe(2n);
    expect(next.leaseTransfer).toMatchObject({
      priorClaimId: 'claim-1',
      priorGeneration: 1n,
      priorEpoch: 1n,
      checkpointStoreId: 'test',
    });
    await expect(store.sync(sync(first))).rejects.toThrow('STALE_EPOCH');
    await expect(interrupt(first)).rejects.toThrow('STALE_EPOCH');
    await expect(reserve(next)).rejects.toThrow('STALE_EPOCH');
    await expect(interrupt(next)).rejects.toThrow('STALE_EPOCH');
    await expect(store.sync(sync(next))).rejects.toThrow('STALE_EPOCH');
    await expect(store.sync(sync(next, true, 2n))).rejects.toThrow('STALE_EPOCH');
    await store.sync(sync(next, true));
    await store.sync(sync(next, true));
    await expect(store.sync(sync(next, false))).rejects.toThrow('STALE_EPOCH');
    await reserve(next);
    expect((await state()).phase).toBe('dispatched');
    await expire();
    await store.expire(id, 2);
    const third = await store.acquire(claim(3));
    expect(third.leaseTransfer).toMatchObject({
      priorEpoch: 2n,
      priorClaimId: 'claim-2',
      lastAttemptId: 'a1',
    });
  });
  it('preserves the original source across a lost destination, then refuses to replay an unproven provider call', async () => {
    const old = await store.acquire(claim(1));
    await reserve(old);
    await expire();
    await store.expire(id, 1);
    const next = await store.acquire(claim(2));
    await expire();
    await store.expire(id, 2);
    const third = await store.acquire(claim(3));
    expect(third.leaseTransfer).toEqual(next.leaseTransfer);
    expect(third.leaseTransfer?.lastAttemptId).toBe('a1');
    await expect(store.sync(sync(third, false, 1n, 1n))).rejects.toThrow('STALE_EPOCH');
    await store.sync(sync(third, false));
    await expect(reserve(third)).rejects.toThrow('STALE_EPOCH');
    await expect(interrupt(third, 'forged output')).rejects.toThrow('STALE_EPOCH');
    await interrupt(third);
    expect(await state()).toMatchObject({
      phase: 'committed',
      pending: false,
      needsReconciliation: true,
    });
    expect(await db.select().from(modelRequests).where(eq(modelRequests.turnId, id))).toHaveLength(
      1,
    );
  });
  it.each(['acquire', 'sync', 'commit'] as const)(
    'closes the turn on revocation during %s without reviving a transferred claim',
    async (at) => {
      const first = await store.acquire(claim(1));
      await reserve(first);
      await expire();
      await store.expire(id, 1);
      const owner = at === 'acquire' ? undefined : await store.acquire(claim(2));
      if (at === 'commit') await store.sync(sync(owner!, true));
      await db.update(agents).set({ isDeleted: true }).where(eq(agents.id, agentId));
      if (at === 'acquire') await expect(store.acquire(claim(2))).rejects.toThrow('REVOKED');
      if (at === 'sync') {
        expect(await store.sync(sync(owner!, true))).toMatchObject({
          revoked: true,
          leaseUntilMs: 0n,
          commands: [],
        });
      }
      if (at === 'commit')
        await expect(interrupt(owner!, 'late result')).rejects.toThrow('REVOKED');
      expect(await state()).toMatchObject({
        phase: 'committed',
        pending: false,
        stopRequested: true,
        finishReason: 'stopped',
        accessRevoked: true,
        needsReconciliation: true,
      });
      expect(await pending('watch')).toHaveLength(0);
      await db.update(agents).set({ isDeleted: false }).where(eq(agents.id, agentId));
      await expect(store.acquire(claim(2))).resolves.toMatchObject({ settled: true });
      if (owner) await expect(reserve(owner)).rejects.toThrow('KEY_REUSED');
      const [answer] = await db
        .select({ text: messages.content })
        .from(messages)
        .where(eq(messages.id, first.assistantMessageId));
      expect(answer?.text ?? '').toBe('');
      expect((await branchHead(db, { userId }, 'tpc_lease'))?.activeTurnId).toBeNull();
      expect(
        await db.select().from(modelRequests).where(eq(modelRequests.turnId, id)),
      ).toHaveLength(1);
    },
  );

  it('applies a user stop that arrives while the new owner is importing the checkpoint', async () => {
    await store.acquire(claim(1));
    await expire();
    await store.expire(id, 1);
    const next = await store.acquire(claim(2));
    await withLockedTurn(db, deployment, id, (turn) =>
      submitCommand(turn, { commandId: 'transfer-stop', kind: 'stop' }, userId),
    );
    const ack = await store.sync(sync(next, true));
    expect(ack.commands).toMatchObject([{ seq: 2n, kind: 'stop' }]);
    await expect(reserve(next)).rejects.toThrow('STALE_EPOCH');
    const result = create(ModelResultSchema, { finishReason: 'stopped' });
    await store.commit(
      create(CommitRequestSchema, {
        turnId: id,
        epoch: next.epoch,
        historyRev: next.historyRev,
        seenSeq: ack.acceptedSeq,
        commitId: 'stop',
        digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
        delta: { case: 'result', value: result },
      }),
    );
    expect(await state()).toMatchObject({
      phase: 'committed',
      finishReason: 'stopped',
      sealedSeq: 2,
      pending: false,
    });
    expect(await pending('watch')).toHaveLength(0);
    expect(await db.select().from(modelRequests).where(eq(modelRequests.turnId, id))).toHaveLength(
      0,
    );
  });

  it('recovers an unclaimed wake and bounds repeated losses', async () => {
    await expire();
    await store.expire(id, 1);
    const first = await store.acquire(claim(2));
    expect(first.leaseTransfer).toBeUndefined();
    expect(first.epoch).toBe(1n);
    for (const generation of [2, 3, 4]) {
      await expire();
      await store.expire(id, generation);
      if (generation < 4) await store.acquire(claim(generation + 1));
    }
    expect(await state()).toMatchObject({
      leaseTransfers: 3,
      generation: 4,
      phase: 'committed',
      pending: false,
    });
  });
  it('never transfers a local-only journal', async () => {
    await store.acquire(acquireRequest(id));
    await expire();
    await store.expire(id, 1);
    expect(await state()).toMatchObject({ phase: 'committed', generation: 1, pending: false });
    expect(await pending('resume')).toHaveLength(0);
  });
});

describe('short-lived recovery objects', () => {
  const ref = (generation = 1) =>
    create(RecoveryObjectRefSchema, {
      turnId: id,
      epoch: BigInt(generation),
      generation: BigInt(generation),
      workerId: 'worker-' + generation,
      claimId: 'claim-' + generation,
    });
  function object(revision = 1n) {
    const body = Buffer.from('opaque sealed checkpoint ' + String(revision));
    return create(RecoveryObjectSchema, {
      body,
      ref: { ...ref(), revision, digest: sha256(body) },
    });
  }
  function memory() {
    const files = new Map<string, Buffer>();
    const io = {
      uploadBuffer: vi.fn(async (path: string, b: Buffer) => {
        files.set(path, b);
      }),
      getFileByteArray: vi.fn(async (path: string) => files.get(path) ?? Buffer.from('')),
      deleteFile: vi.fn(async (path: string) => {
        files.delete(path);
      }),
    };
    return { files, io, objects: io as unknown as FileS3 };
  }
  it('only the next confirmed owner can load a matching previous sealed checkpoint', async () => {
    const { files, objects, io } = memory();
    await store.acquire(claim(1));
    const input = object();
    await storeSnapshot(db, deployment, input, objects);
    await storeSnapshot(db, deployment, input, objects);
    expect(io.uploadBuffer).toHaveBeenCalledTimes(1);
    await expect(fetchSnapshot(db, deployment, ref(), objects)).rejects.toThrow('STALE_EPOCH');
    await storeSnapshot(db, deployment, object(2n), objects);
    await expire();
    await store.expire(id, 1);
    const next = await store.acquire(claim(2));
    await expect(
      fetchSnapshot(db, deployment, { ...ref(2), workerId: 'wrong' }, objects),
    ).rejects.toThrow('STALE_EPOCH');
    const loaded = await fetchSnapshot(db, deployment, ref(2), objects);
    expect(loaded.ref?.revision).toBe(2n);
    expect(loaded.body).toEqual(object(2n).body);
    await expect(storeSnapshot(db, deployment, input, objects)).rejects.toThrow('STALE_EPOCH');
    for (const key of files.keys()) files.set(key, Buffer.from('damaged'));
    await expect(fetchSnapshot(db, deployment, ref(2), objects)).rejects.toThrow(
      'Invalid recovery',
    );
    await store.sync(sync(next, true));
    expect((await pending('snapshot')).map((r) => r.handoff)).toMatchObject([
      { ready: false },
      { ready: false },
    ]);
    await expect(fetchSnapshot(db, deployment, ref(2), objects)).rejects.toThrow('STALE_EPOCH');
  });
  it('rechecks a late PUT after a successful delete of the still-empty key', async () => {
    const { files, objects, io } = memory();
    await store.acquire(claim(1));
    io.uploadBuffer.mockImplementationOnce(async (key, body) => {
      const [reserved] = await pending('snapshot');
      if (reserved.handoff?.kind !== 'snapshot') throw new Error('reservation missing');
      // Expire the reservation while S3 is still processing the request.
      await db
        .update(agentLoopOutbox)
        .set({ attempts: 1 })
        .where(eq(agentLoopOutbox.id, reserved.id));
      await deleteSnapshot(db, deployment, reserved.id, id, reserved.handoff, objects);
      expect(files.size).toBe(0);
      files.set(key, body);
      throw new Error('response lost');
    });
    await expect(storeSnapshot(db, deployment, object(), objects)).rejects.toThrow('response lost');
    expect(files.size).toBe(1);
    const [ticket] = await pending('snapshot');
    expect(ticket?.handoff).toMatchObject({
      kind: 'snapshot',
      ready: false,
      recheckAt: expect.any(Number),
    });
    if (ticket.handoff?.kind !== 'snapshot') throw new Error('locator lost');
    await deleteSnapshot(db, deployment, ticket.id, id, ticket.handoff, objects);
    expect(io.deleteFile).toHaveBeenCalledTimes(1);
    await recheck(ticket.id, objects);
    expect(files.size).toBe(0);
    expect(await pending('snapshot')).toEqual([]);
  });

  async function recheck(rowId: string, objects: FileS3) {
    await db
      .update(agentLoopOutbox)
      .set({
        handoff: sql`jsonb_set(${agentLoopOutbox.handoff},'{recheckAt}','1'::jsonb)`,
        nextAt: new Date(0),
      })
      .where(eq(agentLoopOutbox.id, rowId));
    const [ticket] = await pending('snapshot');
    if (ticket.handoff?.kind !== 'snapshot') throw new Error('missing rescan');
    await deleteSnapshot(db, deployment, ticket.id, id, ticket.handoff, objects);
  }

  it('keeps a cleanup ticket when deletion races the upload; stale bytes never become readable', async () => {
    const { files, objects, io } = memory();
    await store.acquire(claim(1));
    io.uploadBuffer.mockImplementationOnce(async (path, body) => {
      await db.delete(agentOperations).where(eq(agentOperations.id, id));
      files.set(path, body);
    });
    await expect(storeSnapshot(db, deployment, object(), objects)).rejects.toThrow(
      'Turn not found',
    );
    const [row] = await pending('snapshot');
    expect(row.handoff).toMatchObject({ kind: 'snapshot', ready: false });
    if (row.handoff?.kind !== 'snapshot') throw new Error('Missing cleanup');
    await deleteSnapshot(db, deployment, row.id, id, row.handoff, objects);
    expect(files.size).toBe(0);
    await recheck(row.id, objects);
    expect(await pending('snapshot')).toEqual([]);
    await db.delete(agentLoopOutbox).where(eq(agentLoopOutbox.turnId, id));
  });
  it.runIf(process.env.LOOP_TEST_LOCAL_S3 === '1')(
    'round-trips a private recovery object, retires it on transfer and removes it',
    async () => {
      for (const endpoint of [process.env.S3_ENDPOINT, process.env.S3_INTERNAL_ENDPOINT]) {
        if (endpoint && !['localhost', '127.0.0.1'].includes(new URL(endpoint).hostname))
          throw new Error('Local S3 required');
      }
      if (!process.env.S3_ENDPOINT) throw new Error('Local S3 required');
      const objects = new FileS3();
      await store.acquire(claim(1));
      const input = object();
      await storeSnapshot(db, deployment, input, objects);
      await expire();
      await store.expire(id, 1);
      const next = await store.acquire(claim(2));
      const loaded = await fetchSnapshot(db, deployment, ref(2), objects);
      expect(Buffer.from(loaded.body)).toEqual(Buffer.from(input.body));
      await store.sync(sync(next, true));
      const [row] = await pending('snapshot');
      if (row.handoff?.kind !== 'snapshot') throw new Error('Missing cleanup');
      const path = snapshotKey(deployment.LOOP_DEPLOYMENT_ID, id, row.handoff);
      expect(path.startsWith('agent-recovery/v1/')).toBe(true);
      await deleteSnapshot(db, deployment, row.id, id, row.handoff, objects);
      await expect(objects.getFileByteArray(path)).rejects.toThrow();
    },
  );
});
