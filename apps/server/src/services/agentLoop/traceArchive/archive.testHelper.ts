import { randomUUID } from 'node:crypto';

import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentLoopOutbox as jobs, agentOperations, users } from '@/database/schemas';
import { sourceBinding } from '@/database/utils/operationSource';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { TraceBatchSchema, TraceSealSchema } from '@/server/modules/AgentLoop/proto/trace_pb';

import { digest, schema, type TraceObjects } from './codec';
import { drainArchives } from './export';
import { sealTrace as publishSeal } from './store';

export const db = await getTestDB();
export const userId = 'archive-' + randomUUID();
export const deployment: LoopDeployment = {
  LOOP_DEPLOYMENT_ID: 'archive-' + randomUUID(),
  LOOP_ENABLED_USERS: [userId],
  LOOP_ENABLED_AGENTS: ['agent'],
  LOOP_WORKER_URL: 'http://localhost:4500',
  LOOP_GATEWAY_URL: 'http://localhost:4510',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
};
export const operationId = 'op_go_archive_unit_' + randomUUID();
export const identity = { epoch: 2n, operationId, turnId: operationId };
export const makeStep = (seq: number, override: object = {}) => {
  const startedAt = seq * 100;
  const payload = Buffer.from(
    JSON.stringify({
      completedAt: startedAt + 42,
      executionTimeMs: 42,
      loop: { iterationNo: seq, schema },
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
    iterationNo: seq,
    seq: BigInt(seq),
    startMs: BigInt(startedAt),
    type: 'call_llm',
  };
};
export const batch = (...seq: number[]) =>
  create(TraceBatchSchema, {
    ...identity,
    batchId: 'batch-' + seq.join('-'),
    schema,
    steps: seq.map((n) => makeStep(n)),
  });
export const seal = create(TraceSealSchema, { ...identity, expectedSeq: 3n, status: 'done' });
export const memory = new Map<string, Uint8Array>();
export const objects = {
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
export const bucket = objects as unknown as TraceObjects;
export const sealTrace: typeof publishSeal = (d, env, request, store = bucket) =>
  publishSeal(d, env, request, store);
export const readOperation = async () =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, operationId)))[0];
export const loop = {
  assistantMessageId: 'assistant',
  commandDigest: 'test',
  deploymentId: deployment.LOOP_DEPLOYMENT_ID,
  epoch: 2,
  pending: false,
  phase: 'committed',
  tracePolicy: 'full',
  traceSeq: 3,
};

export function setupArchive() {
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
}
export const drain = () => drainArchives(db, deployment.LOOP_DEPLOYMENT_ID, bucket);
