import { TRPCError } from '@trpc/server';
import { and, asc, eq, gt, gte, lte } from 'drizzle-orm';

import {
  agentLoopTraceArchives as archives,
  agentLoopTraceSteps as steps,
  agentLoopTraceVersions as versions,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { FileS3 } from '@/server/modules/S3';

import { readSegment, selectStep, type TraceObjects } from './codec';

export type TraceQuery = {
  operationId: string;
  version?: number;
};

function missing(): never {
  throw new TRPCError({ code: 'NOT_FOUND', message: 'Trace version or step unavailable' });
}

// The router verifies conversation ownership first, on every request. A
// version pins a range, never permissions or the retention deadline.
export async function publication(db: LobeChatDatabase, input: TraceQuery) {
  const [row] = await db
    .select({
      covered: versions.coveredSeq,
      state: versions.state,
      version: versions.revision,
    })
    .from(archives)
    .innerJoin(versions, eq(versions.operationId, archives.operationId))
    .where(
      and(
        eq(archives.operationId, input.operationId),
        gt(archives.expiresAt, new Date()),
        input.version === undefined
          ? eq(versions.revision, archives.revision)
          : eq(versions.revision, input.version),
      ),
    );
  if (!row) missing();
  return row;
}

export async function traceIndex(
  db: LobeChatDatabase,
  input: TraceQuery & { offset: number; limit: number },
) {
  const version = await publication(db, input);
  const end = Math.min(version.covered, input.offset + input.limit);
  const items = await db
    .select({
      actionId: steps.actionId,
      attemptId: steps.attemptId,
      completedAt: steps.completedAt,
      digest: steps.digest,
      epoch: steps.epoch,
      runNo: steps.runNo,
      seq: steps.seq,
      sizeBytes: steps.sizeBytes,
      startedAt: steps.startedAt,
      stepType: steps.stepType,
    })
    .from(steps)
    .where(
      and(
        eq(steps.operationId, input.operationId),
        gt(steps.seq, input.offset),
        lte(steps.seq, end),
      ),
    )
    .orderBy(asc(steps.seq));
  return {
    ...version,
    items: items.map(({ seq, ...entry }) => ({ ...entry, stepIndex: seq - 1 })),
    nextOffset: end < version.covered ? end : undefined,
    operationId: input.operationId,
  };
}

export async function traceStep(
  db: LobeChatDatabase,
  input: TraceQuery & { stepIndex: number; compareTo?: number },
  objects?: TraceObjects,
) {
  const version = await publication(db, input);
  const storage = objects ?? new FileS3();
  const cache = new Map<string, Promise<Buffer>>();
  const load = async (index: number) => {
    if (index < 0 || index >= version.covered) missing();
    const [entry] = await db
      .select()
      .from(steps)
      .where(and(eq(steps.operationId, input.operationId), eq(steps.seq, index + 1)));
    if (!entry) missing();
    let data = cache.get(entry.objectKey);
    if (!data) {
      data = readSegment(storage, entry.objectKey);
      cache.set(entry.objectKey, data);
    }
    return selectStep(entry, await data);
  };
  const step = await load(input.stepIndex);
  const comparison = input.compareTo === undefined ? undefined : await load(input.compareTo);
  return { ...version, comparison, operationId: input.operationId, step };
}

export async function* streamSteps(
  db: LobeChatDatabase,
  storage: TraceObjects,
  operationId: string,
  covered: number,
) {
  let cached: { bytes: Buffer; key: string } | undefined;
  let next = 1;
  while (next <= covered) {
    const page = await db
      .select()
      .from(steps)
      .where(and(eq(steps.operationId, operationId), gte(steps.seq, next), lte(steps.seq, covered)))
      .orderBy(asc(steps.seq))
      .limit(64);
    if (page.length === 0) missing();
    for (const entry of page) {
      if (entry.seq !== next++) missing();
      if (!cached || entry.objectKey !== cached.key) {
        cached = { bytes: await readSegment(storage, entry.objectKey), key: entry.objectKey };
      }
      yield selectStep(entry, cached.bytes);
    }
  }
}
