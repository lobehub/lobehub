import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { zstdDecompressSync } from 'node:zlib';

import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentLoopOutbox as jobs, agentOperations, users } from '@/database/schemas';
import { sourceBinding } from '@/database/utils/operationSource';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { TraceBatchSchema, TraceSealSchema } from '@/server/modules/AgentLoop/proto/trace_pb';
import { FileS3 } from '@/server/modules/S3';

import { digest, schema, type TraceObjects } from './codec';
import { drainArchives, exportTrace, purgeTracePage } from './export';
import { contextSchema } from './pool';
import {
  publication as getVersion,
  publicationRecord,
  traceIndex as getIndex,
  traceStep,
} from './read';
import { scheduleArchiveCheck } from './reconcile';
import { readPool } from './resolve';
import { appendTrace, sealTrace as publishSeal } from './store';

const db = await getTestDB();
const userId = 'archive-' + randomUUID();
const deployment: LoopDeployment = {
  LOOP_DEPLOYMENT_ID: 'archive-test',
  LOOP_ENABLED_USERS: [userId],
  LOOP_ENABLED_AGENTS: ['agent'],
  LOOP_WORKER_URL: 'http://localhost:4500',
  LOOP_GATEWAY_URL: 'http://localhost:4510',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
};
const operationId = 'op_go_archive_unit_' + randomUUID();
const identity = { epoch: 2n, operationId, turnId: operationId };
const makeStep = (seq: number, override: object = {}) => {
  const startedAt = seq * 100;
  const payload = Buffer.from(
    JSON.stringify({
      completedAt: startedAt + 42,
      executionTimeMs: 42,
      loop: { runNo: seq, schema },
      messagesDelta: [{ content: 'step-' + seq, role: 'assistant' }],
      startedAt,
      stepIndex: seq - 1,
      stepType: 'call_llm',
      totalCost: 0,
      totalTokens: 10,
      ...override,
    }),
  );
  return {
    digest: Buffer.from(digest(payload), 'hex'),
    endMs: BigInt(startedAt + 42),
    payload,
    runNo: seq,
    seq: BigInt(seq),
    startMs: BigInt(startedAt),
    type: 'call_llm',
  };
};
const batch = (...seq: number[]) =>
  create(TraceBatchSchema, {
    ...identity,
    batchId: 'batch-' + seq.join('-'),
    schema,
    steps: seq.map((n) => makeStep(n)),
  });
const seal = create(TraceSealSchema, { ...identity, expectedSeq: 3n, status: 'done' });
const memory = new Map<string, Uint8Array>();
const objects = {
  listFileKeys: vi.fn(async (prefix: string, limit: number) =>
    [...memory.keys()]
      .filter((key) => key.startsWith(prefix))
      .sort()
      .slice(0, limit),
  ),
  deleteFile: vi.fn(async (key: string) => {
    memory.delete(key);
  }),
  getFileByteArray: vi.fn(async (key: string) => {
    const data = memory.get(key);
    if (!data) throw Object.assign(new Error('missing object'), { name: 'NoSuchKey' });
    return data;
  }),
  uploadBuffer: vi.fn(async (key: string, bytes: Buffer) => {
    memory.set(key, bytes);
  }),
  uploadStream: vi.fn(async (key: string, stream: AsyncIterable<Uint8Array>) => {
    const output = [];
    for await (const chunk of stream) output.push(chunk);
    memory.set(key, Buffer.concat(output));
  }),
};
const bucket = objects as unknown as TraceObjects;
const publication: typeof getVersion = (d, i, store = bucket) => getVersion(d, i, store);
const traceIndex: typeof getIndex = (d, i, store = bucket) => getIndex(d, i, store);
const sealTrace: typeof publishSeal = (d, env, request, store = bucket) =>
  publishSeal(d, env, request, store);
const manifest = async (store = bucket) =>
  (await publicationRecord(db, { operationId }, undefined, store)).index;
const segmentReads = () =>
  objects.getFileByteArray.mock.calls.filter(([key]) => !key.includes('/directory-'));
const segmentKeys = () => [...memory.keys()].filter((key) => !key.includes('/directory-'));
const expire = async () => {
  await db
    .update(agentOperations)
    .set({
      metadata: sql`jsonb_set(${agentOperations.metadata},'{loopTrace,expiresAt}','1'::jsonb)`,
    })
    .where(eq(agentOperations.id, operationId));
  await db
    .update(jobs)
    .set({ nextAt: new Date(1) })
    .where(and(eq(jobs.turnId, operationId), eq(jobs.kind, 'purge')));
};
// Local diagnostic only. Keep storage in memory so this isolates PostgreSQL,
// index validation, zstd and JSON costs from object-service latency.
async function profileSteps() {
  const select = vi.spyOn(db, 'select');
  try {
    for (const depth of [1, 100, 200, 300, 400, 500]) {
      const timings = { index: [] as number[], read: [] as number[] };
      let indexQueries = 0,
        reads = 0,
        objectsRead = 0;
      for (let repeat = 0; repeat < 21; repeat++) {
        select.mockClear();
        const start = performance.now();
        const pool = await readPool(await manifest(), depth);
        expect(pool.plan({ outputRef: `list-${depth}` }).messages?.length).toBe(depth);
        const middle = performance.now();
        indexQueries = select.mock.calls.length;
        select.mockClear();
        objects.getFileByteArray.mockClear();
        const { step } = await traceStep(db, { operationId, stepIndex: depth - 1 }, bucket);
        const end = performance.now();
        expect(step.contextEngine?.output).toHaveLength(depth);
        reads = select.mock.calls.length;
        objectsRead = objects.getFileByteArray.mock.calls.length;
        if (repeat) {
          timings.index.push(middle - start);
          timings.read.push(end - middle);
        }
      }
      const percentiles = (ms: number[]) => {
        const sorted = [...ms].sort((a, b) => a - b);
        return { p50: +sorted[9].toFixed(2), p95: +sorted[18].toFixed(2) };
      };
      console.info(
        'trace-read-local',
        JSON.stringify({
          depth,
          indexQueries,
          reads,
          objectsRead,
          indexMs: percentiles(timings.index),
          readMs: percentiles(timings.read),
        }),
      );
    }
  } finally {
    select.mockRestore();
  }
}
const readOperation = async () =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, operationId)))[0];
const loop = {
  assistantMessageId: 'assistant',
  commandDigest: 'test',
  deploymentId: 'archive-test',
  epoch: 2,
  pending: false,
  phase: 'committed',
  tracePolicy: 'full',
  traceSeq: 3,
};

beforeEach(async () => {
  memory.clear();
  vi.clearAllMocks();
  await db.insert(users).values({ id: userId }).onConflictDoNothing();
  await db.insert(agentOperations).values({
    appContext: { sourceBinding: sourceBinding({ userId }) },
    completedAt: new Date(),
    completionReason: 'done',
    id: operationId,
    metadata: { loop },
    model: 'fixture',
    provider: 'local',
    status: 'done',
    totalTokens: 30,
    userId,
  });
});
afterEach(async () => {
  await db.delete(jobs).where(eq(jobs.turnId, operationId));
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(agentOperations).where(eq(agentOperations.id, operationId));
});

describe('immutable trace publication', () => {
  const check = (id = deployment.LOOP_DEPLOYMENT_ID) =>
    scheduleArchiveCheck(db, id, operationId, bucket);
  const drain = () => drainArchives(db, deployment.LOOP_DEPLOYMENT_ID, bucket);
  const elapse = async () => {
    await db
      .update(agentOperations)
      .set({ completedAt: new Date(Date.now() - 180_000) })
      .where(eq(agentOperations.id, operationId));
    await db
      .update(jobs)
      .set({ nextAt: new Date(1) })
      .where(and(eq(jobs.turnId, operationId), eq(jobs.kind, 'archive')));
    await drain();
  };
  const acceptCapture = () =>
    db
      .update(agentOperations)
      .set({ metadata: { loop: { ...loop, traceSealStatus: 'done' } } })
      .where(eq(agentOperations.id, operationId));

  it('classifies a not-yet-contiguous export before opening storage', async () => {
    await check();
    await expect(exportTrace(db, await readOperation(), bucket)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(objects.uploadStream).not.toHaveBeenCalled();
  });

  it('rejects invalid purge roots before accessing storage', async () => {
    await expect(purgeTracePage(bucket, 'agent-traces/v1/')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(objects.listFileKeys).not.toHaveBeenCalled();
    expect(objects.deleteFile).not.toHaveBeenCalled();
  });

  it('keeps at most four deletions active and a failed page available for retry', async () => {
    const root = 'agent-traces/v1/' + 'a'.repeat(64) + '/' + 'b'.repeat(64) + '/';
    const files = Array.from({ length: 10 }, (_, i) => root + 'snapshot-' + (i + 1) + '.json.zst');
    let active = 0,
      peak = 0;
    const seen = new Set<string>();
    let fail = true;
    const storage = {
      listFileKeys: async () => [...files, root + 'not-a-snapshot', 'unowned'],
      deleteFile: async (key: string) => {
        peak = Math.max(peak, ++active);
        await nextTurn();
        active--;
        if (fail && key === files[1]) throw new Error('temporary');
        seen.add(key);
        return { $metadata: {} };
      },
    };
    await expect(purgeTracePage(storage, root)).rejects.toThrow('temporary');
    expect(peak).toBe(4);
    expect(active).toBe(0);
    expect(seen.size).toBeLessThan(files.length - 1);
    expect(seen.has(files[1])).toBe(false);
    fail = false;
    await expect(purgeTracePage(storage, root)).resolves.toBe(true);
    expect(seen).toEqual(new Set(files));
  });

  it.each([true, false])(
    'recovers a lost producer seal through settlement, steps first=%s',
    async (first) => {
      await acceptCapture();
      const put = () => appendTrace(db, deployment, bucket, batch(1, 2, 3));
      if (first) await put();
      await check();
      if (!first) {
        expect(await publication(db, { operationId })).toMatchObject({
          state: 'pending',
          covered: 0,
        });
        await put();
      }
      const published = await publication(db, { operationId });
      expect(published).toMatchObject({ state: 'ready', covered: 3 });
      await Promise.all([check(), put(), sealTrace(db, deployment, seal)]);
      expect(await publication(db, { operationId })).toEqual(published);
      await drain();
      expect((await readOperation()).traceS3Key).toMatch(/snapshot-\d+\.json\.zst$/);
      expect(objects.uploadStream).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the committed seal pending across a gap and repairs only on the missing step', async () => {
    await acceptCapture();
    await appendTrace(db, deployment, bucket, batch(1, 3));
    await check();
    expect(await publication(db, { operationId })).toMatchObject({ state: 'pending', covered: 1 });
    await elapse();
    expect(await publication(db, { operationId })).toMatchObject({
      state: 'incomplete',
      covered: 1,
    });
    expect(objects.uploadStream).not.toHaveBeenCalled();
    await appendTrace(db, deployment, bucket, batch(2));
    expect(await publication(db, { operationId })).toMatchObject({ state: 'ready', covered: 3 });
  });

  it('does not upgrade a producer loss even when every sequence number was delivered', async () => {
    await acceptCapture();
    await appendTrace(db, deployment, bucket, batch(1, 2, 3));
    await sealTrace(db, deployment, {
      ...seal,
      incomplete: true,
      reason: 'provider input missing',
    });
    await check();
    await elapse();
    expect(await publication(db, { operationId })).toMatchObject({
      state: 'incomplete',
      covered: 3,
    });
    expect(objects.uploadStream).not.toHaveBeenCalled();
  });

  it('finds a fully lost producer through settlement and allows a complete late seal until expiry', async () => {
    await check('other');
    await expect(publication(db, { operationId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await check();
    await check();
    await drain();
    expect(await publication(db, { operationId })).toMatchObject({
      covered: 0,
      state: 'recording',
      version: 1,
    });
    await elapse();
    const incomplete = await publication(db, { operationId });
    expect(incomplete).toMatchObject({ covered: 0, state: 'incomplete', version: 2 });
    await check();
    expect(await publication(db, { operationId })).toEqual(incomplete);
    expect((await appendTrace(db, deployment, bucket, batch(1, 2, 3))).state).toBe('incomplete');
    expect((await sealTrace(db, deployment, seal)).state).toBe('ready');
    expect(await publication(db, { operationId, version: incomplete.version })).toEqual(incomplete);
    await drain();
    expect((await readOperation()).traceS3Key).toMatch(/snapshot-4\.json\.zst$/);
    await check();
    await drain();
    expect(objects.uploadStream).toHaveBeenCalledTimes(1);
  });
  it('detects holes after an early seal without scanning objects and recovers on late batch arrival', async () => {
    await appendTrace(db, deployment, bucket, batch(1, 3));
    await sealTrace(db, deployment, seal);
    objects.getFileByteArray.mockClear();
    await elapse();
    expect(segmentReads()).toHaveLength(0);
    const gap = await publication(db, { operationId });
    expect(gap).toMatchObject({ covered: 1, state: 'incomplete' });
    expect((await sealTrace(db, deployment, seal)).version).toBe(String(gap.version));
    expect((await appendTrace(db, deployment, bucket, batch(2))).state).toBe('ready');
    await expect(sealTrace(db, deployment, { ...seal, incomplete: true })).rejects.toMatchObject({
      code: Code.AlreadyExists,
    });
    await drain();
    expect(objects.uploadStream).toHaveBeenCalledTimes(1);
  });
  it('rejects an old proposed range, then accepts the correct seal after Commit', async () => {
    await db
      .update(agentOperations)
      .set({ completedAt: null, metadata: { loop: { ...loop, phase: 'dispatched' } } })
      .where(eq(agentOperations.id, operationId));
    await appendTrace(db, deployment, bucket, batch(1, 2));
    await sealTrace(db, deployment, { ...seal, expectedSeq: 2n });
    await db
      .update(agentOperations)
      .set({
        completedAt: new Date(),
        metadata: sql`jsonb_set(${agentOperations.metadata},'{loop}',${JSON.stringify(loop)}::jsonb)`,
      })
      .where(eq(agentOperations.id, operationId));
    await check();
    expect(await publication(db, { operationId })).toMatchObject({
      covered: 2,
      state: 'incomplete',
    });
    await appendTrace(db, deployment, bucket, batch(3));
    expect((await sealTrace(db, deployment, seal)).state).toBe('ready');
    await drain();
    expect(objects.uploadStream).toHaveBeenCalledTimes(1);
  });
  it('delivers immediately even if the exporter clock is ahead of PostgreSQL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 15_000);
      await appendTrace(db, deployment, bucket, batch(1, 2, 3));
      await sealTrace(db, deployment, seal);
      await drain();
      expect(objects.uploadStream).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('schedules a snapshot even when the worker sealed before the operation committed', async () => {
    await db
      .update(agentOperations)
      .set({ completedAt: null, metadata: { loop: { ...loop, phase: 'dispatched' } } })
      .where(eq(agentOperations.id, operationId));
    await appendTrace(db, deployment, bucket, batch(1, 2, 3));
    await sealTrace(db, deployment, seal);
    await drain();
    expect(objects.uploadStream).not.toHaveBeenCalled();
    await db
      .update(agentOperations)
      .set({
        completedAt: new Date(),
        metadata: sql`jsonb_set(${agentOperations.metadata},'{loop}',${JSON.stringify(loop)}::jsonb)`,
      })
      .where(eq(agentOperations.id, operationId));
    await check();
    await drain();
    expect(objects.uploadStream).toHaveBeenCalledTimes(1);
  });
  it('does not allocate an archive for excluded or expired turns, including late retries', async () => {
    await db
      .update(agentOperations)
      .set({ metadata: { loop: { ...loop, tracePolicy: 'off' } } })
      .where(eq(agentOperations.id, operationId));
    await check();
    await expect(publication(db, { operationId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await db
      .update(agentOperations)
      .set({ createdAt: new Date(1), metadata: { loop } })
      .where(eq(agentOperations.id, operationId));
    await check();
    await expect(publication(db, { operationId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(appendTrace(db, deployment, bucket, batch(1))).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    expect(objects.uploadBuffer).not.toHaveBeenCalled();
  });
  it('does not resurrect a purged archive after a late append or reconciliation', async () => {
    const upload = objects.uploadBuffer.getMockImplementation()!;
    objects.uploadBuffer.mockImplementationOnce(async (key, bytes) => {
      await upload(key, bytes);
      await db
        .update(agentOperations)
        .set({ appContext: { sourceBinding: sourceBinding({ userId, topicId: 'gone' }) } })
        .where(eq(agentOperations.id, operationId));
    });
    objects.deleteFile.mockRejectedValueOnce(new Error('cleanup retry'));
    await expect(appendTrace(db, deployment, bucket, batch(1))).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    expect(memory.size).toBe(1);
    await drain();
    expect(memory.size).toBe(0);
    await check();
    await expect(sealTrace(db, deployment, seal)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    await expect(appendTrace(db, deployment, bucket, batch(1))).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    expect(objects.uploadBuffer).toHaveBeenCalledOnce();
    expect((await readOperation()).metadata?.loopTrace).toBeUndefined();
  });

  it('cleans an export landing after the owner was revoked and the prefix swept', async () => {
    await appendTrace(db, deployment, bucket, batch(1, 2, 3));
    await sealTrace(db, deployment, seal);
    const upload = objects.uploadStream.getMockImplementation()!;
    objects.uploadStream.mockImplementationOnce(async (key, stream) => {
      await upload(key, stream);
      const bytes = memory.get(key)!;
      memory.delete(key);
      await db
        .update(agentOperations)
        .set({ metadata: { loop: { ...loop, accessRevoked: true } } })
        .where(eq(agentOperations.id, operationId));
      await check();
      await drain();
      expect(memory.size).toBe(0);
      memory.set(key, bytes);
    });
    await expect(exportTrace(db, await readOperation(), bucket)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(memory.size).toBe(0);
    expect((await readOperation()).traceS3Key).toBeNull();
  });

  it('reclaims partial exports and unindexed uploads only inside an expired owned prefix', async () => {
    await appendTrace(db, deployment, bucket, batch(1));
    const key = await exportTrace(db, await readOperation(), bucket);
    const prefix = key.slice(0, key.lastIndexOf('/') + 1);
    const orphan = prefix + 'a'.repeat(64) + '.zst';
    const unrelated = prefix + 'another-op/' + 'b'.repeat(64) + '.zst';
    const neighbor = prefix.slice(0, -1) + '-other/snapshot-1.json.zst';
    for (const extra of [orphan, unrelated, neighbor]) memory.set(extra, Buffer.from('fixture'));
    await appendTrace(db, deployment, bucket, batch(2, 3));
    await sealTrace(db, deployment, seal);
    const final = await exportTrace(db, await readOperation(), bucket);
    expect(final).not.toEqual(key);
    await drainArchives(db, deployment.LOOP_DEPLOYMENT_ID, bucket);
    expect(objects.deleteFile).not.toHaveBeenCalled();
    await expire();
    await drainArchives(db, 'other-deployment', bucket);
    expect(objects.deleteFile).not.toHaveBeenCalled();
    objects.deleteFile.mockRejectedValueOnce(new Error('retry cleanup'));
    await drainArchives(db, deployment.LOOP_DEPLOYMENT_ID, bucket);
    expect((await readOperation()).traceS3Key).toBeNull();
    await drainArchives(db, deployment.LOOP_DEPLOYMENT_ID, bucket);
    expect([...memory.keys()].sort()).toEqual([unrelated, neighbor].sort());
    expect(objects.listFileKeys).toHaveBeenCalledWith(prefix, 65);
  });
  it('does not publish or return an export when retention expires during upload', async () => {
    await appendTrace(db, deployment, bucket, batch(1, 2, 3));
    await sealTrace(db, deployment, seal);
    const upload = objects.uploadStream.getMockImplementation()!;
    objects.uploadStream.mockImplementationOnce(async (key, stream) => {
      await upload(key, stream);
      await expire();
    });
    await expect(exportTrace(db, await readOperation(), bucket)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await readOperation()).traceS3Key).toBeNull();
    await drainArchives(db, deployment.LOOP_DEPLOYMENT_ID, bucket);
    expect(memory.size).toBe(0);
  });
  it.each([50, 40])(
    'resolves a 500-call prefix once per segment and keeps the export incremental (%i calls per batch)',
    { timeout: 60_000 },
    async (width) => {
      await db
        .update(agentOperations)
        .set({ metadata: { loop: { ...loop, traceSeq: 500 } } })
        .where(eq(agentOperations.id, operationId));
      for (let first = 1; first <= 500; first += width) {
        const steps = Array.from({ length: Math.min(width, 501 - first) }, (_, index) => {
          const seq = first + index;
          const message = `m-${seq}`;
          const node = `list-${seq}`;
          return makeStep(seq, {
            contextEngine: {
              inputRefs: { temperature: 'p-zero' },
              outputRef: node,
              pool: {
                ...(seq === 1 && { 'p-zero': 0 }),
                [message]: { role: 'user', content: `private-message-${seq}` },
                [node]: { ...(seq > 1 && { base: `list-${seq - 1}` }), refs: [message] },
              },
            },
          });
        });
        await appendTrace(
          db,
          deployment,
          bucket,
          create(TraceBatchSchema, { ...identity, batchId: `long-${first}`, schema, steps }),
        );
      }
      expect((await sealTrace(db, deployment, { ...seal, expectedSeq: 500n })).state).toBe('ready');
      const [index] = await (await manifest()).entries([1]);
      expect(JSON.stringify(index)).not.toMatch(/private-message|temperature|p-zero|list-/);
      objects.getFileByteArray.mockClear();
      const { step } = await traceStep(db, { operationId, stepIndex: 499 }, bucket);
      expect(step.contextEngine?.output).toHaveLength(500);
      const expected = Array.from({ length: 500 }, (_, i) => ({
        content: `private-message-${i + 1}`,
        role: 'user',
      }));
      expect(step.contextEngine?.output).toEqual(expected);
      const segments = Math.ceil(500 / width);
      expect(segmentReads()).toHaveLength(segments);
      // The prefix spans more than the manifest's in-memory leaf cache.
      // A single lookup must not re-fetch the same immutable directory page.
      const keys = objects.getFileByteArray.mock.calls.map(([name]) => name);
      expect(new Set(keys).size).toBe(keys.length);
      objects.getFileByteArray.mockClear();
      const pair = await traceStep(db, { operationId, stepIndex: 499, compareTo: 405 }, bucket);
      expect(pair.step).toEqual(step);
      expect(pair.comparison?.contextEngine?.output).toEqual(expected.slice(0, 406));
      const pairKeys = objects.getFileByteArray.mock.calls.map(([name]) => name);
      expect(new Set(pairKeys).size).toBe(pairKeys.length);
      expect(segmentReads()).toHaveLength(segments);
      objects.getFileByteArray.mockClear();
      const key = await exportTrace(db, await readOperation(), bucket);
      expect(segmentReads()).toHaveLength(segments);
      const file = JSON.parse(zstdDecompressSync(memory.get(key)!).toString());
      expect(file.steps[499].context.payload).toEqual({ temperature: 0 });
      expect(file.steps[499].contextEngine).not.toHaveProperty('output');
      expect(Object.keys(file.steps[499].contextEngine.pool)).toHaveLength(2);
      if (width === 50 && process.env.LOOP_TEST_TRACE_PROFILE === '1') await profileSteps();
    },
  );
  it('reads a reset at step 500 without scanning the discarded prefix or expanding its parameter owners', async () => {
    const last = 500;
    await db
      .update(agentOperations)
      .set({ metadata: { loop: { ...loop, traceSeq: last } } })
      .where(eq(agentOperations.id, operationId));
    for (let first = 1; first <= last; first += 50) {
      const steps = Array.from({ length: 50 }, (_, i) => {
        const seq = first + i;
        const contextEngine =
          seq === 500
            ? { inputRefs: { temperature: 'temp' }, outputRef: 'list-499' }
            : {
                inputRefs: { temperature: 'temp' },
                outputRef: 'list-' + seq,
                pool: {
                  ...(seq === 1 && { temp: 0 }),
                  ['list-' + seq]: {
                    ...(seq > 1 && seq !== 498 && { base: 'list-' + (seq - 1) }),
                    refs: seq === 498 ? ['m-201', 'm-498', 'm-201'] : ['m-' + seq],
                  },
                  ['m-' + seq]: { role: 'user', content: 'message-' + seq },
                },
              };
        return makeStep(seq, { contextEngine });
      });
      await appendTrace(
        db,
        deployment,
        bucket,
        create(TraceBatchSchema, { ...identity, batchId: 'reset-' + first, schema, steps }),
      );
    }
    const query = () => traceStep(db, { operationId, stepIndex: 499 }, bucket);
    const pending = await query();
    expect(pending.step.contextEngine?.output).toEqual(
      [201, 498, 201, 499].map((seq) => ({ content: 'message-' + seq, role: 'user' })),
    );
    expect(pending.step.contextEngine?.input).toEqual({ temperature: 0 });
    const before = performance.now();
    expect((await sealTrace(db, deployment, { ...seal, expectedSeq: 500n })).state).toBe('ready');
    const sealMs = performance.now() - before;
    const count = vi.spyOn(db, 'select');
    let reads = 0;
    const times: number[] = [];
    try {
      const reps = process.env.LOOP_TEST_TRACE_PROFILE === '1' ? 21 : 1;
      for (let round = 0; round < reps; round++) {
        count.mockClear();
        objects.getFileByteArray.mockClear();
        const start = performance.now();
        const res = await query();
        if (round) times.push(performance.now() - start);
        reads = count.mock.calls.length;
        expect(res.step).toEqual(pending.step);
        expect(segmentReads()).toHaveLength(3);
      }
    } finally {
      count.mockRestore();
    }
    if (times.length) {
      times.sort((a, b) => a - b);
      console.info(
        'trace-read-reset',
        JSON.stringify({ reads, objects: 3, sealMs, p50: times[9], p95: times[18] }),
      );
    }
    // A detached message value does not reintroduce the old list whose
    // output happened to define it. A stale pinned revision uses the same prefix.
    expect(reads).toBeLessThanOrEqual(6);
    const pinned = await traceStep(
      db,
      { operationId, stepIndex: 499, version: pending.version },
      bucket,
    );
    expect(pinned.step).toEqual(pending.step);
    const pair = await traceStep(db, { operationId, stepIndex: 499, compareTo: 204 }, bucket);
    expect(pair.step).toEqual(pending.step);
    expect(pair.comparison?.contextEngine?.output).toHaveLength(205);
    // Corruption in an unrelated leaf must not cause a prefix scan.
    const root = await manifest();
    const body = JSON.parse(
      zstdDecompressSync(
        memory.get(root.root + 'directory-' + root.previous + '.json.zst')!,
      ).toString(),
    );
    memory.set(root.root + 'directory-' + body.pages['289'] + '.json.zst', Buffer.from('corrupt'));
    expect((await query()).step).toEqual(pending.step);
  });
  it('follows sparse branches across blank headers and rejects a corrupt list backlink', async () => {
    const count = 273;
    await db
      .update(agentOperations)
      .set({ metadata: { loop: { ...loop, traceSeq: count } } })
      .where(eq(agentOperations.id, operationId));
    for (let first = 1; first <= count; first += 40) {
      const steps = Array.from({ length: Math.min(40, count - first + 1) }, (_, offset) => {
        const seq = first + offset;
        if (seq !== 273 && seq % 2) return makeStep(seq);
        return makeStep(seq, {
          contextEngine:
            seq === 273
              ? { outputRef: 'list-130' }
              : {
                  outputRef: 'list-' + seq,
                  inputRefs: { temperature: 'p' },
                  pool: {
                    ...(seq === 2 && { p: 0 }),
                    ['m-' + seq]: seq,
                    ['list-' + seq]: {
                      ...(seq > 2 && { base: 'list-' + (seq - 2) }),
                      refs: ['m-' + seq],
                    },
                  },
                },
        });
      });
      await appendTrace(
        db,
        deployment,
        bucket,
        create(TraceBatchSchema, { ...identity, batchId: 'sparse-' + first, schema, steps }),
      );
    }
    const read = () => traceStep(db, { operationId, stepIndex: 272, compareTo: 271 }, bucket);
    const previous = await read();
    expect((await sealTrace(db, deployment, { ...seal, expectedSeq: 273n })).state).toBe('ready');
    const indexed = await read();
    expect(indexed.step).toEqual(previous.step);
    expect(indexed.comparison).toEqual(previous.comparison);
    expect(indexed.step.contextEngine?.output).toHaveLength(65);
    expect(indexed.comparison?.contextEngine?.output).toHaveLength(136);
    expect(indexed.comparison?.contextEngine?.input).toEqual({ temperature: 0 });
    const directory = await manifest();
    const body = JSON.parse(
      zstdDecompressSync(
        memory.get(directory.root + 'directory-' + directory.previous + '.json.zst')!,
      ).toString(),
    );
    memory.set(
      directory.root + 'directory-' + body.links['257'] + '.json.zst',
      memory.get(directory.root + 'directory-' + body.links['129'] + '.json.zst')!,
    );
    await expect(read()).rejects.toThrow(/context references/);
  });
  it('refuses a revoked trace policy or a different tenant prefix before fetching storage', async () => {
    await appendTrace(db, deployment, bucket, batch(1));
    objects.getFileByteArray.mockClear();
    const current = await manifest();
    const [entry] = await current.entries([1]);
    await current.insert([
      { ...entry, objectKey: `agent-traces/v1/unrelated/${'a'.repeat(64)}.zst` },
    ]);
    const ref = await current.save({ ...current.archive, revision: current.archive.revision + 1 });
    await db
      .update(agentOperations)
      .set({
        metadata: sql`jsonb_set(${agentOperations.metadata},'{loopTrace}',(${agentOperations.metadata}->'loopTrace') || ${JSON.stringify({ ref, revision: current.archive.revision + 1 })}::jsonb)`,
      })
      .where(eq(agentOperations.id, operationId));
    objects.getFileByteArray.mockClear();
    await expect(traceStep(db, { operationId, stepIndex: 0 }, bucket)).rejects.toThrow(
      /context references/,
    );
    expect(segmentReads()).toHaveLength(0);
    objects.getFileByteArray.mockClear();
    await db
      .update(agentOperations)
      .set({ metadata: { loop: { ...loop, tracePolicy: 'off' } } })
      .where(eq(agentOperations.id, operationId));
    await expect(traceStep(db, { operationId, stepIndex: 0 }, bucket)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(objects.getFileByteArray).not.toHaveBeenCalled();
  });
  it('restores the selected frozen call across segments without reading the discarded history', async () => {
    const tools = [{ function: { name: 'read' }, type: 'function' }];
    const message = { content: 'ordered', role: 'user' };
    const reply = { content: 'reply', role: 'assistant' };
    const write = (seq: number, contextEngine: object) =>
      appendTrace(db, deployment, bucket, {
        ...batch(seq),
        steps: create(TraceBatchSchema, {
          steps: [
            makeStep(seq, {
              context: { phase: 'call_llm', payload: { model: 'fixture' } },
              contextEngine,
            }),
          ],
        }).steps,
      });
    await write(1, {
      inputRefs: { tools: 'p-1' },
      outputRef: 'list-1',
      pool: { 'list-1': { refs: ['m-1'] }, 'm-1': { content: 'obsolete' }, 'p-1': tools },
    });
    await write(3, {
      inputRefs: { temperature: 'p-t' },
      outputRef: 'list-3',
      pool: { 'list-3': { base: 'list-2', refs: ['m-3'] }, 'm-3': reply },
    });
    await sealTrace(db, deployment, seal);
    const ready = await write(2, {
      inputRefs: { temperature: 'p-t', tools: 'p-1' },
      outputRef: 'list-2',
      pool: { 'list-2': { refs: ['m-2'] }, 'm-2': message, 'p-t': 0 },
    });
    expect(ready.state).toBe('ready');
    objects.getFileByteArray.mockClear();
    const selected = await traceStep(db, { operationId, stepIndex: 2 }, bucket);
    expect(selected.step.contextEngine).toEqual({
      input: { temperature: 0 },
      output: [message, reply],
    });
    expect(selected.step.context?.payload).toMatchObject({ temperature: 0, model: 'fixture' });
    expect(segmentReads()).toHaveLength(2);
    expect(objects.uploadStream).not.toHaveBeenCalled();
    objects.getFileByteArray.mockClear();
    const pair = await traceStep(db, { operationId, stepIndex: 1, compareTo: 2 }, bucket);
    expect(pair.step.context?.payload).toMatchObject({ temperature: 0, tools });
    expect(pair.comparison).toEqual(selected.step);
    expect(segmentReads()).toHaveLength(3);
    const key = await exportTrace(db, await readOperation(), bucket);
    const file = JSON.parse(zstdDecompressSync(memory.get(key)!).toString());
    expect(file.steps[0].context.payload.tools).toEqual(tools);
    expect(file.steps[1].context.payload).toEqual({ temperature: 0, model: 'fixture' });
    expect(file.steps[2].context.payload).toMatchObject({ temperature: 0, tools: [] });
    expect(file.steps[2].contextEngine.pool['list-3']).toEqual({ base: 'list-2', refs: ['m-3'] });
  });

  it('preserves special dictionary keys across validation, frozen reads and legacy exports', async () => {
    const inputRefs = {
      ['__proto__']: 'constructor',
      constructor: 'prototype',
      prototype: '__proto__',
      hasOwnProperty: 'hasOwnProperty',
      toString: 'toString',
      temperature: '__proto__',
    };
    const pool = {
      ['__proto__']: 0,
      constructor: { ownValue: 'trace', ['__proto__']: { nested: true } },
      prototype: 'label',
      hasOwnProperty: null,
      toString: false,
    };
    // Go interns each parameter under its first input key, then can reuse
    // the value under another key without sending the dictionary again.
    const first = makeStep(1, {
      contextEngine: {
        inputRefs: {
          activate: '__proto__',
          model: 'prototype',
          descriptor: 'constructor',
          index: 'hasOwnProperty',
          enabled: 'toString',
        },
        pool,
      },
    });
    const second = makeStep(2, { contextEngine: { inputRefs } });
    await appendTrace(db, deployment, bucket, {
      ...batch(1),
      steps: create(TraceBatchSchema, { steps: [first] }).steps,
    });
    await appendTrace(db, deployment, bucket, {
      ...batch(2),
      steps: create(TraceBatchSchema, { steps: [second] }).steps,
    });
    await appendTrace(db, deployment, bucket, batch(3));
    expect((await sealTrace(db, deployment, seal)).state).toBe('ready');
    const { step } = await traceStep(db, { operationId, stepIndex: 1 }, bucket);
    const input = step.contextEngine?.input;
    expect(Object.getPrototypeOf(input!)).toBeNull();
    expect(input).toEqual({
      ['__proto__']: pool.constructor,
      constructor: 'label',
      prototype: 0,
      hasOwnProperty: null,
      toString: false,
      temperature: 0,
    });
    expect(step.context?.payload).toEqual({ temperature: 0 });
    expect(Object.hasOwn(Object.prototype, 'ownValue')).toBe(false);
    const key = await exportTrace(db, await readOperation(), bucket);
    const file = JSON.parse(zstdDecompressSync(memory.get(key)!).toString());
    expect(file.steps[0].contextEngine.pool).toEqual(pool);
    expect(file.steps[1].contextEngine.inputRefs).toEqual(inputRefs);
    expect(file.steps[1].context.payload).toEqual({ temperature: 0 });
    const checked = contextSchema.parse({ inputRefs, pool });
    expect(checked.inputRefs).toEqual(inputRefs);
    expect(checked.pool).toEqual(pool);
  });

  it('cold-loads previously unreferenced parameters once when exporting a historical dictionary', async () => {
    const tools = [{ type: 'function', function: { name: 'fixture' } }];
    const pool = { ['__proto__']: 0, data: tools };
    const inputRefs = { temperature: '__proto__', tools: 'data' };
    for (const seq of [1, 2, 3]) {
      const contextEngine = seq === 1 ? { pool } : { inputRefs };
      const steps = create(TraceBatchSchema, { steps: [makeStep(seq, { contextEngine })] }).steps;
      await appendTrace(db, deployment, bucket, { ...batch(seq), steps });
    }
    expect((await sealTrace(db, deployment, seal)).state).toBe('ready');
    const { step } = await traceStep(db, { operationId, stepIndex: 1 }, bucket);
    expect(step.context?.payload).toEqual({ temperature: 0, tools });
    objects.getFileByteArray.mockClear();
    const key = await exportTrace(db, await readOperation(), bucket);
    const file = JSON.parse(zstdDecompressSync(memory.get(key)!).toString());
    expect(file.steps[1].context.payload).toEqual(step.context?.payload);
    expect(file.steps[2].context.payload).toEqual({ temperature: 0 });
    // Three streamed batches and a single cold read for both parameters.
    expect(segmentReads()).toHaveLength(4);
  });

  it('validates special input names with the same reference bounds before any upload', async () => {
    const steps = create(TraceBatchSchema, {
      steps: [makeStep(1, { contextEngine: { inputRefs: { ['__proto__']: '' } } })],
    }).steps;
    await expect(appendTrace(db, deployment, bucket, { ...batch(1), steps })).rejects.toMatchObject(
      { code: Code.InvalidArgument },
    );
    expect(objects.uploadBuffer).not.toHaveBeenCalled();
  });

  it('marks a broken reference incomplete instead of exporting a seemingly valid snapshot', async () => {
    const broken = create(TraceBatchSchema, {
      ...identity,
      batchId: 'broken',
      schema,
      steps: [
        makeStep(1, {
          contextEngine: { outputRef: 'list', pool: { list: { refs: ['missing'] } } },
        }),
        makeStep(2),
        makeStep(3),
      ],
    });
    await appendTrace(db, deployment, bucket, broken);
    expect((await sealTrace(db, deployment, seal)).state).toBe('incomplete');
    await expect(exportTrace(db, await readOperation(), bucket)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(objects.uploadStream).not.toHaveBeenCalled();
  });
  it('fills gaps without changing a previously published range and exports the legacy shape', async () => {
    const first = await appendTrace(db, deployment, bucket, batch(1, 3));
    expect(first).toMatchObject({ acceptedSeq: 3n, coveredSeq: 1n, state: 'recording' });
    expect(await sealTrace(db, deployment, seal)).toMatchObject({
      coveredSeq: 1n,
      state: 'pending',
    });
    const next = await appendTrace(db, deployment, bucket, batch(2));
    expect(next).toMatchObject({ acceptedSeq: 3n, coveredSeq: 3n, state: 'ready' });
    expect(await appendTrace(db, deployment, bucket, batch(2))).toEqual(next);
    expect(await sealTrace(db, deployment, seal)).toEqual(next);
    const old = await traceIndex(db, {
      limit: 20,
      offset: 0,
      operationId,
      version: Number(first.version),
    });
    expect(old.items.map((step) => step.stepIndex)).toEqual([0]);
    await expect(
      traceStep(db, { operationId, stepIndex: 1, version: Number(first.version) }, bucket),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const page = await traceIndex(db, { limit: 2, offset: 0, operationId });
    expect(page.nextOffset).toBe(2);
    objects.getFileByteArray.mockClear();
    const selected = await traceStep(
      db,
      { compareTo: 0, operationId, stepIndex: 2, version: page.version },
      bucket,
    );
    expect(selected.step.messagesDelta?.[0].content).toEqual('step-3');
    expect(selected.comparison?.stepIndex).toBe(0);
    expect(segmentReads()).toHaveLength(1);
    expect(objects.uploadStream).not.toHaveBeenCalled();
    await drainArchives(db, deployment.LOOP_DEPLOYMENT_ID, bucket);
    const row = await readOperation();
    expect(row.traceS3Key).toMatch(/snapshot-3\.json\.zst$/);
    const file = JSON.parse(zstdDecompressSync(memory.get(row.traceS3Key!)!).toString());
    expect(file).toMatchObject({
      operationId,
      traceId: operationId,
      totalSteps: 3,
      totalTokens: 30,
    });
    expect(file.steps.map((step: { stepIndex: number }) => step.stepIndex)).toEqual([0, 1, 2]);
    await exportTrace(db, row, bucket);
    expect(objects.uploadStream).toHaveBeenCalledTimes(1);
  });
  it('refuses changed data under one key, revoked policy and stale unaccepted ranges', async () => {
    await appendTrace(db, deployment, bucket, batch(1));
    const conflict = create(TraceBatchSchema, {
      ...identity,
      batchId: 'reused',
      schema,
      steps: [makeStep(1, { totalTokens: 12 })],
    });
    await expect(appendTrace(db, deployment, bucket, conflict)).rejects.toMatchObject({
      code: Code.AlreadyExists,
    });
    await expect(
      appendTrace(db, deployment, bucket, { ...batch(1), epoch: 3n }),
    ).rejects.toMatchObject({ code: Code.FailedPrecondition });
    await expect(
      appendTrace(db, deployment, bucket, { ...batch(4), epoch: 1n }),
    ).rejects.toMatchObject({ code: Code.FailedPrecondition });
    await expect(
      appendTrace(db, { ...deployment, LOOP_DEPLOYMENT_ID: 'other' }, bucket, batch(1)),
    ).rejects.toMatchObject({ code: Code.PermissionDenied });
    const secret = create(TraceBatchSchema, {
      ...identity,
      batchId: 'secret',
      schema,
      steps: [makeStep(2, { headers: { Authorization: 'forbidden' } })],
    });
    await expect(appendTrace(db, deployment, bucket, secret)).rejects.toMatchObject({
      code: Code.InvalidArgument,
    });
    await db
      .update(agentOperations)
      .set({ metadata: { loop: { ...loop, tracePolicy: 'off' } } })
      .where(eq(agentOperations.id, operationId));
    await expect(appendTrace(db, deployment, bucket, batch(2))).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
  });
  it('quarantines proven object loss without treating a temporary read error as corruption', async () => {
    for (const seq of [1, 2, 3]) await appendTrace(db, deployment, bucket, batch(seq));
    const sealed = await sealTrace(db, deployment, seal);
    const version = Number(sealed.version);
    const index = () => traceIndex(db, { limit: 3, offset: 0, operationId, version });
    const read = (stepIndex: number) => traceStep(db, { operationId, stepIndex }, bucket);
    objects.getFileByteArray.mockRejectedValueOnce(new Error('busy'));
    await expect(read(0)).rejects.toThrow('busy');
    expect((await index()).state).toBe('ready');
    const firstKey = segmentKeys()[0];
    memory.delete(firstKey);
    await expect(read(0)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(await index()).toMatchObject({ state: 'incomplete', unavailableSteps: [0] });
    // A second segment can fail independently. The warning never replaces
    // unrelated rows, and a pinned version cannot mask a newly observed gap.
    const tail = segmentKeys().at(-1)!;
    memory.set(tail, Buffer.from('invalid compressed bytes'));
    await expect(read(2)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(await publication(db, { operationId })).toMatchObject({
      state: 'incomplete',
      unavailableSteps: [0, 2],
    });
    expect((await read(1)).step.stepIndex).toBe(1);
    await expect(exportTrace(db, await readOperation(), bucket, version)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await appendTrace(db, deployment, bucket, batch(1, 2));
    expect((await index()).unavailableSteps).toEqual([0, 2]);
    await appendTrace(db, deployment, bucket, batch(1));
    expect((await index()).unavailableSteps).toEqual([2]);
    await appendTrace(db, deployment, bucket, batch(3));
    expect((await index()).state).toBe('ready');
    expect(await publication(db, { operationId })).toMatchObject({ state: 'ready', covered: 3 });
    expect((await read(2)).step.stepIndex).toBe(2);
  });
  it('marks an acknowledged segment lost when the compatibility exporter catches it first', async () => {
    await appendTrace(db, deployment, bucket, batch(1, 2, 3));
    await sealTrace(db, deployment, seal);
    memory.set([...memory.keys()][0], Buffer.from('bad'));
    await drain();
    expect(await publication(db, { operationId })).toMatchObject({
      state: 'incomplete',
      unavailableSteps: [0, 1, 2],
    });
    expect((await readOperation()).traceS3Key).toBeNull();
    await appendTrace(db, deployment, bucket, batch(1, 2, 3));
    await drain();
    expect((await readOperation()).traceS3Key).toMatch(/snapshot-/);
  });
  it('requires verified contents and rechecks expiry even on a pinned version', async () => {
    objects.getFileByteArray.mockRejectedValueOnce(new Error('unavailable'));
    await expect(appendTrace(db, deployment, bucket, batch(1))).rejects.toThrow('unavailable');
    await expect(traceIndex(db, { limit: 1, offset: 0, operationId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const first = await appendTrace(db, deployment, bucket, batch(1, 2, 3));
    await sealTrace(db, deployment, seal);
    await expire();
    await expect(
      traceStep(db, { operationId, stepIndex: 0, version: Number(first.version) }, bucket),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await drainArchives(db, deployment.LOOP_DEPLOYMENT_ID, bucket);
    expect(objects.deleteFile).toHaveBeenCalled();
  });
  it.runIf(process.env.LOOP_TEST_LOCAL_S3 === '1')(
    'round trips through a local private S3 bucket',
    async () => {
      for (const raw of [process.env.S3_ENDPOINT, process.env.S3_INTERNAL_ENDPOINT]) {
        expect(['127.0.0.1', 'localhost']).toContain(new URL(raw!).hostname);
      }
      const s3 = new FileS3();
      await appendTrace(db, deployment, s3, batch(1, 2, 3));
      await sealTrace(db, deployment, seal, s3);
      const key = await exportTrace(db, await readOperation(), s3);
      const file = JSON.parse(zstdDecompressSync(await s3.getFileByteArray(key)).toString());
      expect(file.steps.length).toBe(3);
      const link = await s3.createPreSignedUrlForPreview(key);
      const [segment] = await (await manifest(s3)).entries([1]);
      await s3.deleteFile(segment.objectKey);
      await expect(traceStep(db, { operationId, stepIndex: 1 }, s3)).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
      });
      expect(await publication(db, { operationId }, s3)).toMatchObject({
        state: 'incomplete',
        unavailableSteps: [0, 1, 2],
      });
      await appendTrace(db, deployment, s3, batch(1, 2, 3));
      expect((await publication(db, { operationId }, s3)).state).toBe('ready');
      expect((await traceStep(db, { operationId, stepIndex: 1 }, s3)).step.stepIndex).toBe(1);
      expect((await fetch(link)).ok).toBe(true);
      expect((await fetch(link.split('?')[0])).ok).toBe(false);
      await expire();
      await drainArchives(db, deployment.LOOP_DEPLOYMENT_ID, s3);
      expect((await fetch(link)).ok).toBe(false);
    },
  );
});
