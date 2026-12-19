import { zstdDecompressSync } from 'node:zlib';

import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentLoopTraceArchives, agentOperations } from '@/database/schemas';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { TraceBatchSchema, TraceSealSchema } from '@/server/modules/AgentLoop/proto/trace_pb';
import { FileS3 } from '@/server/modules/S3';

import { digest, schema, type TraceObjects } from './codec';
import { drainArchives, exportTrace } from './export';
import { traceIndex, traceStep } from './read';
import { appendTrace, sealTrace } from './store';

const db = await getTestDB();
const deployment: LoopDeployment = {
  LOOP_DEPLOYMENT_ID: 'archive-test',
  LOOP_ENABLED_USERS: ['user'],
  LOOP_ENABLED_AGENTS: ['agent'],
  LOOP_WORKER_URL: 'http://localhost:4500',
  LOOP_GATEWAY_URL: 'http://localhost:4510',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
};
const operationId = 'op_go_archive_unit';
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
  deleteFile: vi.fn(async (key: string) => {
    memory.delete(key);
  }),
  getFileByteArray: vi.fn(async (key: string) => {
    const data = memory.get(key);
    if (!data) throw new Error('missing object');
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
  await db.insert(agentOperations).values({
    completedAt: new Date(),
    completionReason: 'done',
    id: operationId,
    metadata: { loop },
    model: 'fixture',
    provider: 'local',
    status: 'done',
    totalTokens: 30,
    userId: 'user',
  });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.id, operationId));
});

describe('immutable trace publication', () => {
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
    expect(objects.getFileByteArray).toHaveBeenCalledTimes(1);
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
  it('requires verified contents and rechecks expiry even on a pinned version', async () => {
    objects.getFileByteArray.mockRejectedValueOnce(new Error('unavailable'));
    await expect(appendTrace(db, deployment, bucket, batch(1))).rejects.toThrow('unavailable');
    await expect(traceIndex(db, { limit: 1, offset: 0, operationId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const first = await appendTrace(db, deployment, bucket, batch(1, 2, 3));
    await sealTrace(db, deployment, seal);
    await db
      .update(agentLoopTraceArchives)
      .set({ expiresAt: new Date(1) })
      .where(eq(agentLoopTraceArchives.operationId, operationId));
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
      await sealTrace(db, deployment, seal);
      const key = await exportTrace(db, await readOperation(), s3);
      const file = JSON.parse(zstdDecompressSync(await s3.getFileByteArray(key)).toString());
      expect(file.steps.length).toBe(3);
      const link = await s3.createPreSignedUrlForPreview(key);
      expect((await fetch(link)).ok).toBe(true);
      expect((await fetch(link.split('?')[0])).ok).toBe(false);
      await db
        .update(agentLoopTraceArchives)
        .set({ expiresAt: new Date(1) })
        .where(eq(agentLoopTraceArchives.operationId, operationId));
      await drainArchives(db, deployment.LOOP_DEPLOYMENT_ID, s3);
      expect((await fetch(link)).ok).toBe(false);
    },
  );
});
