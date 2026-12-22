import { TRPCError } from '@trpc/server';
import { and, sql } from 'drizzle-orm';

import { agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { liveOperationSource } from '@/database/utils/operationSource';
import { FileS3 } from '@/server/modules/S3';

import { archiveRoot, selectStep, type TraceObjects } from './codec';
import { readPublishedSegment, unavailableSteps } from './health';
import { TraceManifest } from './manifest';
import { recordable, summaryColumn, unexpired } from './registry';
import { frozenSteps } from './resolve';

export type TraceQuery = { operationId: string; version?: number };
function missing(): never {
  throw new TRPCError({ code: 'NOT_FOUND', message: 'Trace version or step unavailable' });
}

/** A frozen version controls content only. The current tenant, permission,
 * capture policy and original expiry are checked on every read. */
export async function activeHead(db: LobeChatDatabase, id: string) {
  const [row] = await db
    .select({
      workspaceId: op.workspaceId,
      userId: op.userId,
      head: summaryColumn,
      deployment: sql<string>`${op.metadata}->'loop'->>'deploymentId'`,
    })
    .from(op)
    .where(and(recordable(id), liveOperationSource(), unexpired()));
  if (!row?.head || row.head.format !== 2) missing();
  return {
    head: row.head,
    deployment: row.deployment,
    root: archiveRoot(JSON.stringify([row.workspaceId, row.userId]), id),
  };
}

export async function publicationRecord(
  db: LobeChatDatabase,
  input: TraceQuery,
  expectedRoot?: string,
  objects?: TraceObjects,
) {
  const { operationId: id } = input;
  const { head, deployment, root } = await activeHead(db, id);
  if (expectedRoot && expectedRoot !== root) missing();
  if (input.version !== undefined && (input.version <= 0 || input.version > head.revision))
    missing();
  const current = await TraceManifest.open(
    objects ?? new FileS3(),
    root,
    head.ref,
    id,
    head.revision,
  );
  if (current.archive.deploymentId !== deployment || current.archive.expiresAt <= new Date())
    missing();
  const index = input.version === undefined ? current : await current.at(input.version);
  const archive = index.archive;
  if (archive.deploymentId !== deployment || archive.expiresAt <= new Date()) missing();
  const gaps = unavailableSteps(current.archive.missingReason).filter(
    (n) => n < archive.coveredSeq,
  );
  return {
    index,
    root,
    expiresAt: new Date(Math.min(head.expiresAt, archive.expiresAt.getTime())),
    version: {
      covered: archive.coveredSeq,
      version: archive.revision,
      state: archive.state,
      ...(gaps.length ? { state: 'incomplete', unavailableSteps: gaps } : {}),
    },
  };
}

export async function assertRetained(db: LobeChatDatabase, id: string, expectedRoot: string) {
  if ((await activeHead(db, id)).root !== expectedRoot) missing();
}
export async function publication(db: LobeChatDatabase, input: TraceQuery, objects?: TraceObjects) {
  const { version, root } = await publicationRecord(db, input, undefined, objects);
  await assertRetained(db, input.operationId, root);
  return version;
}
export async function traceIndex(
  db: LobeChatDatabase,
  input: TraceQuery & { offset: number; limit: number },
  objects?: TraceObjects,
) {
  const { version, index, root } = await publicationRecord(db, input, undefined, objects);
  const end = Math.min(version.covered, input.offset + input.limit);
  const items = [];
  for (let start = input.offset + 1; start <= end; start += 128) {
    const rows = await index.range(start, Math.min(end, start + 127));
    if (rows.length !== Math.min(128, end - start + 1)) missing();
    for (const {
      actionId,
      attemptId,
      completedAt,
      digest,
      epoch,
      iterationNo,
      seq,
      sizeBytes,
      startedAt,
      stepType,
    } of rows)
      items.push({
        actionId,
        attemptId,
        completedAt,
        digest,
        epoch,
        iterationNo,
        stepIndex: seq - 1,
        sizeBytes,
        startedAt,
        stepType,
      });
  }
  await assertRetained(db, input.operationId, root);
  return {
    ...version,
    items,
    nextOffset: end < version.covered ? end : undefined,
    operationId: input.operationId,
  };
}
export async function traceStep(
  db: LobeChatDatabase,
  input: TraceQuery & { stepIndex: number; compareTo?: number },
  objects?: TraceObjects,
) {
  const { version, root, index } = await publicationRecord(db, input, undefined, objects);
  const indices = [input.stepIndex];
  if (input.compareTo !== undefined) indices.push(input.compareTo);
  if (indices.some((n) => !Number.isInteger(n) || n < 0 || n >= version.covered)) missing();
  const [step, comparison] = await frozenSteps(
    db,
    index.objects,
    input.operationId,
    root,
    index,
    indices.map((n) => n + 1),
  );
  await assertRetained(db, input.operationId, root);
  return { ...version, comparison, operationId: input.operationId, step };
}

export async function* streamSteps(db: LobeChatDatabase, index: TraceManifest) {
  const { operationId, coveredSeq } = index.archive;
  let cached: { bytes: Buffer; key: string } | undefined;
  let next = 1;
  while (next <= coveredSeq) {
    const page = await index.range(next, Math.min(coveredSeq, next + 63));
    if (!page.length) missing();
    for (const entry of page) {
      if (entry.seq !== next++) missing();
      if (!cached || entry.objectKey !== cached.key)
        cached = {
          bytes: await readPublishedSegment(
            db,
            index.objects,
            operationId,
            entry.objectKey,
            index.root,
          ),
          key: entry.objectKey,
        };
      yield index.withCompletion(selectStep(entry, cached.bytes));
    }
  }
}
