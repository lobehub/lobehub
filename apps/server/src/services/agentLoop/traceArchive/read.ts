import { TRPCError } from '@trpc/server';
import { and, asc, eq, gt, gte, lte, sql } from 'drizzle-orm';

import {
  agentLoopTraceArchives as archives,
  agentLoopTraceSteps as steps,
  agentLoopTraceVersions as versions,
  agentOperations,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { FileS3 } from '@/server/modules/S3';

import { archiveRoot, selectStep, type TraceObjects } from './codec';
import { readPublishedSegment, unavailableSteps } from './health';
import { frozenSteps, segmentColumns } from './resolve';
import { canRetainTrace } from './retirement';

export type TraceQuery = {
  operationId: string;
  version?: number;
};

function missing(): never {
  throw new TRPCError({ code: 'NOT_FOUND', message: 'Trace version or step unavailable' });
}

// The router verifies conversation ownership first, on every request. A
// version pins a range, never permissions or the retention deadline.
export async function publicationRecord(
  db: LobeChatDatabase,
  input: TraceQuery,
  expectedRoot?: string,
) {
  const [row] = await db
    .select({
      covered: versions.coveredSeq,
      expiresAt: archives.expiresAt,
      state: versions.state,
      missingReason: archives.missingReason,
      userId: agentOperations.userId,
      version: versions.revision,
      workspaceId: agentOperations.workspaceId,
    })
    .from(archives)
    .innerJoin(versions, eq(versions.operationId, archives.operationId))
    .innerJoin(agentOperations, eq(archives.operationId, agentOperations.id))
    .where(
      and(
        eq(archives.operationId, input.operationId),
        canRetainTrace(),
        sql`${agentOperations.metadata}->'loop'->>'tracePolicy' = 'full'`,
        sql`${agentOperations.metadata}->'loop'->>'deploymentId' = ${archives.deploymentId}`,
        gt(archives.expiresAt, new Date()),
        input.version === undefined
          ? eq(versions.revision, archives.revision)
          : eq(versions.revision, input.version),
      ),
    );
  if (!row) missing();
  const { userId, workspaceId, expiresAt, missingReason, ...version } = row;
  const root = archiveRoot(JSON.stringify([workspaceId, userId]), input.operationId);
  if (expectedRoot && expectedRoot !== root) missing();
  const gaps = unavailableSteps(missingReason).filter((index) => index < version.covered);
  return {
    expiresAt,
    root,
    version: {
      ...version,
      ...(gaps.length ? { state: 'incomplete', unavailableSteps: gaps } : {}),
    },
  };
}

export async function publication(db: LobeChatDatabase, input: TraceQuery) {
  return (await publicationRecord(db, input)).version;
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
  const { version, root } = await publicationRecord(db, input);
  const indices = [input.stepIndex];
  if (input.compareTo !== undefined) indices.push(input.compareTo);
  if (indices.some((index) => !Number.isInteger(index) || index < 0 || index >= version.covered))
    missing();
  const [step, comparison] = await frozenSteps(
    db,
    objects ?? new FileS3(),
    input.operationId,
    root,
    indices.map((index) => index + 1),
  );
  await publicationRecord(db, { operationId: input.operationId, version: version.version }, root);
  return { ...version, comparison, operationId: input.operationId, step };
}

export async function* streamSteps(
  db: LobeChatDatabase,
  storage: TraceObjects,
  operationId: string,
  covered: number,
  root: string,
) {
  let cached: { bytes: Buffer; key: string } | undefined;
  let next = 1;
  while (next <= covered) {
    const page = await db
      // Export reads the original payload directly, without fetching the
      // context directory or the unused per-step timing and action fields.
      .select(segmentColumns)
      .from(steps)
      .where(and(eq(steps.operationId, operationId), gte(steps.seq, next), lte(steps.seq, covered)))
      .orderBy(asc(steps.seq))
      .limit(64);
    if (page.length === 0) missing();
    for (const entry of page) {
      if (entry.seq !== next++) missing();
      if (!cached || entry.objectKey !== cached.key) {
        cached = {
          bytes: await readPublishedSegment(db, storage, operationId, entry.objectKey, root),
          key: entry.objectKey,
        };
      }
      yield selectStep(entry, cached.bytes);
    }
  }
}
