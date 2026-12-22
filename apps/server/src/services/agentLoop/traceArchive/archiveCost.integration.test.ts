import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

import { fromBinary } from '@bufbuild/protobuf';
import { type ExecutionSnapshot, resolveContextEngineSteps } from '@lobechat/agent-tracing';
import { eq, sql } from 'drizzle-orm';
import { expect, it } from 'vitest';

import { getTestDatabaseUrl, getTestDB } from '@/database/core/getTestDB';
import { agentLoopOutbox, agentOperations, users } from '@/database/schemas';
import { sourceBinding } from '@/database/utils/operationSource';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { TraceBatchSchema, TraceSealSchema } from '@/server/modules/AgentLoop/proto/trace_pb';
import { FileS3 } from '@/server/modules/S3';

import { empty, probe } from '../sqlProbe.testHelper';
import { archiveRoot, type TraceObjects } from './codec';
import { exportTrace } from './export';
import { traceStep } from './read';
import { appendTrace, sealTrace } from './store';

const deployment: LoopDeployment = {
  LOOP_DEPLOYMENT_ID: 'wire-profile',
  LOOP_ENABLED_USERS: ['user'],
  LOOP_ENABLED_AGENTS: ['agent'],
  LOOP_WORKER_URL: 'http://localhost:4500',
  LOOP_GATEWAY_URL: 'http://localhost:4510',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
};

const phase = () => ({
  ...empty(),
  gets: 0,
  puts: 0,
  directoryGets: 0,
  directoryPuts: 0,
  downloaded: 0,
  uploaded: 0,
});
type Phase = ReturnType<typeof phase>;

// Measure payloads at the bucket API. Retries, auth headers and multipart
// operations are not inferred from the number of successful calls.
function observe(s3: FileS3, stats: Phase): TraceObjects {
  return {
    deleteFile: s3.deleteFile.bind(s3),
    listFileKeys: s3.listFileKeys.bind(s3),
    async getFileByteArray(...args) {
      const bytes = await s3.getFileByteArray(...args);
      stats.gets++;
      if (args[0].includes('/directory-')) stats.directoryGets++;
      stats.downloaded += bytes.byteLength;
      return bytes;
    },
    async uploadBuffer(...args) {
      const result = await s3.uploadBuffer(...args);
      stats.puts++;
      if (args[0].includes('/directory-')) stats.directoryPuts++;
      stats.uploaded += args[1].byteLength;
      return result;
    },
    async uploadStream(...args) {
      const result = await s3.uploadStream(...args);
      stats.puts++;
      stats.uploaded += result.size;
      return result;
    },
  };
}

async function profile(
  { db, measure }: Awaited<ReturnType<typeof probe>>,
  s3: FileS3,
  dir: string,
  steps: number,
  repetition: number,
) {
  const names = (await readdir(dir)).filter((n) => /^batch-\d{6}\.pb$/.test(n)).sort();
  const sealBytes = await readFile(path.join(dir, 'seal.pb'));
  const seal = fromBinary(TraceSealSchema, sealBytes);
  expect(seal.expectedSeq).toBe(BigInt(steps));
  expect(seal.incomplete).toBe(false);
  const operationId = 'op_go_wire_' + randomUUID();
  const userId = 'cost-' + randomUUID();
  const prefix = archiveRoot(JSON.stringify([null, userId]), operationId);
  const phases = {
    append: phase(),
    seal: phase(),
    first: phase(),
    last: phase(),
    pair: phase(),
    export: phase(),
  };
  let wireBytes = sealBytes.byteLength;
  let rawBytes = 0;
  const epoch = Number(seal.epoch);
  await db.insert(users).values({ id: userId }).onConflictDoNothing();
  const [op] = await db
    .insert(agentOperations)
    .values({
      completedAt: new Date(),
      completionReason: 'done',
      appContext: { sourceBinding: sourceBinding({ userId }) },
      id: operationId,
      metadata: {
        loop: {
          assistantMessageId: 'assistant',
          commandDigest: 'test',
          deploymentId: deployment.LOOP_DEPLOYMENT_ID,
          generation: 1,
          epoch,
          pending: false,
          phase: 'committed',
          tracePolicy: 'full',
          traceSeq: steps,
        },
      },
      model: 'm',
      provider: 'p',
      status: 'done',
      userId,
    })
    .returning();
  try {
    const receiver = observe(s3, phases.append);
    for (const name of names) {
      const input = await readFile(path.join(dir, name));
      wireBytes += input.byteLength;
      const batch = fromBinary(TraceBatchSchema, input);
      expect(batch.operationId).toBe(seal.operationId);
      expect(batch.turnId).toBe(seal.turnId);
      for (const step of batch.steps) rawBytes += step.payload.byteLength;
      // Only the synthetic outer identity is rebound to the local row. Each
      // step's bytes, digest, order, epoch and the batch limits stay unchanged.
      const ack = await measure(phases.append, () =>
        appendTrace(db, deployment, receiver, { ...batch, operationId, turnId: operationId }),
      );
      expect(ack.coveredSeq).toBe(batch.steps.at(-1)!.seq);
    }
    expect(phases.append.gets - phases.append.directoryGets).toBe(names.length);
    expect(phases.append.puts - phases.append.directoryPuts).toBe(names.length);
    const final = await measure(phases.seal, () =>
      sealTrace(
        db,
        deployment,
        { ...seal, operationId, turnId: operationId },
        observe(s3, phases.seal),
      ),
    );
    expect(final.state).toBe('ready');
    const byIndex = (p: Phase, stepIndex: number, compareTo?: number) =>
      measure(p, () => traceStep(db, { operationId, stepIndex, compareTo }, observe(s3, p)));
    const first = await byIndex(phases.first, 0);
    const last = await byIndex(phases.last, steps - 1);
    const pair = await byIndex(phases.pair, steps - 1, 0);
    expect(first.step.contextEngine?.output).toHaveLength(1);
    expect(last.step.contextEngine?.output).toHaveLength(steps);
    expect(pair.step).toEqual(last.step);
    expect(pair.comparison).toEqual(first.step);
    expect(phases.first.gets - phases.first.directoryGets).toBe(1);
    expect(phases.last.gets - phases.last.directoryGets).toBe(names.length);
    expect(phases.pair.gets - phases.pair.directoryGets).toBe(names.length);
    const snapshot = await measure(phases.export, () =>
      exportTrace(db, op, observe(s3, phases.export)),
    );
    const archived = await s3.getFileByteArray(snapshot);
    expect(phases.export.gets - phases.export.directoryGets).toBe(names.length);
    expect(archived.byteLength).toBe(phases.export.uploaded);
    const expanded = zstdDecompressSync(archived);
    const file: ExecutionSnapshot = JSON.parse(expanded.toString());
    expect(file.steps).toHaveLength(steps);
    const resolved = resolveContextEngineSteps(file.steps);
    for (const [i, step] of file.steps.entries()) {
      expect(step.stepIndex).toBe(i);
      const call = resolved.get(step);
      expect(call?.input).toEqual({ model: 'm' });
      expect(call?.output).toHaveLength(i + 1);
      if (i === 0 || i === steps - 1)
        expect(call?.output).toEqual((i ? last : first).step.contextEngine?.output);
    }
    const [stats] = await db
      .select({
        rows: sql<number>`count(*)::int`,
        rowBytes: sql<number>`sum(pg_column_size(${agentOperations}))::int`,
        directoryBytes: sql<number>`sum(pg_column_size(${agentOperations.metadata}->'loopTrace'))::int`,
      })
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId));
    expect(stats.rows).toBe(1);
    // Optional synthetic fixture for the independent DC decoder. The profile
    // owns this random prefix and uses the loopback-only bucket checked below.
    if (process.env.LOOP_PROFILE_SHARE_DIRECTORY === '1' && repetition === 1) {
      const target = path.join(dir, 'archive');
      await mkdir(target, { mode: 0o700 });
      const [record] = await db
        .select({
          head: sql<unknown>`${agentOperations.metadata}->'loopTrace'`,
          key: agentOperations.traceS3Key,
        })
        .from(agentOperations)
        .where(eq(agentOperations.id, operationId));
      await writeFile(
        path.join(target, 'owner.json'),
        JSON.stringify({
          ...record,
          operationId,
          userId,
          prefix,
          deploymentId: deployment.LOOP_DEPLOYMENT_ID,
        }),
        { flag: 'wx', mode: 0o600 },
      );
      for (const key of await s3.listFileKeys(prefix)) {
        if (!key.startsWith(prefix) || !key.endsWith('.zst'))
          throw new Error('Invalid synthetic archive');
        await writeFile(path.join(target, path.basename(key)), await s3.getFileByteArray(key), {
          flag: 'wx',
          mode: 0o600,
        });
      }
    }
    expect(stats.directoryBytes).toBeLessThan(1024);
    console.info(
      'ARCHIVE_PROFILE',
      JSON.stringify({
        steps,
        repetition,
        epoch,
        batches: names.length,
        wireBytes,
        rawBytes,
        exportBytes: expanded.byteLength,
        ...stats,
        phases,
      }),
    );
  } finally {
    try {
      await clearProfile(s3, prefix);
    } finally {
      await db.delete(users).where(eq(users.id, userId));
      await db.delete(agentLoopOutbox).where(eq(agentLoopOutbox.turnId, operationId));
      await db.delete(agentOperations).where(eq(agentOperations.id, operationId));
    }
  }
}

async function clearProfile(s3: FileS3, prefix: string) {
  const keys = await s3.listFileKeys(prefix);
  for (const key of keys) {
    if (!key.startsWith(prefix)) throw new Error('unexpected temporary object');
    await s3.deleteFile(key);
  }
  expect(await s3.listFileKeys(prefix)).toEqual([]);
}

const directory = process.env.LOOP_PROFILE_BATCH_DIR;
it.runIf(directory && process.env.LOOP_TEST_LOCAL_S3 === '1' && process.env.TEST_SERVER_DB === '1')(
  'replays synthetic worker batches through PostgreSQL, object storage, one-step reads and the legacy reader',
  async () => {
    const url = await getTestDatabaseUrl();
    for (const endpoint of [url, process.env.S3_ENDPOINT, process.env.S3_INTERNAL_ENDPOINT]) {
      if (!endpoint || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname))
        throw new Error('Use loopback services');
    }
    const repetitions = Number(process.env.LOOP_PROFILE_REPEATS ?? 1);
    if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 10)
      throw new Error('Expected 1 through 10 repetitions');
    await getTestDB();
    const fixture = await probe(url);
    try {
      const counts = (await readdir(directory!))
        .filter((n) => /^[1-9]\d{0,3}$/.test(n))
        .map(Number)
        .sort((a, b) => a - b);
      if (!counts.length) throw new Error('No synthetic worker batches');
      const s3 = new FileS3();
      for (let repetition = 1; repetition <= repetitions; repetition++)
        for (const steps of repetition % 2 ? counts : counts.toReversed())
          await profile(fixture, s3, path.join(directory!, String(steps)), steps, repetition);
    } finally {
      await fixture.close();
    }
  },
  1200000,
);
