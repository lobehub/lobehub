import { TRPCError } from '@trpc/server';
import { and, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { hostPhase } from '@/server/utils/loopHostObservation';

import { archiveRoot, readSegment, SegmentDigestError, type TraceObjects } from './codec';
import { TraceManifest } from './manifest';
import { recordable, summaryColumn, unexpired } from './registry';
import { publishRevision } from './revision';

// Distinct from producer gaps, which a storage retry cannot repair.
// Public step numbers are zero based. The stored value never includes a
// provider error, an object path or content from the affected object.
const prefix = 'unavailable trace steps ';
export function unavailableSteps(reason: string | null) {
  if (!reason?.startsWith(prefix)) return [];
  return reason.slice(prefix.length).split(',').map(Number);
}
function reasonFor(indices: number[]) {
  return indices.length ? prefix + indices.join(',') : null;
}
// Only an exact, verified replacement of a referenced segment can heal loss.
export function repairedReason(
  before: { objectKey: string; seq: number }[],
  key: string,
  reason: string | null,
) {
  const missing = unavailableSteps(reason);
  if (!missing.length) return reason;
  const fixed = new Set(before.filter((row) => row.objectKey === key).map((row) => row.seq - 1));
  return reasonFor(missing.filter((i) => !fixed.has(i)));
}

async function reportLoss(
  db: LobeChatDatabase,
  objects: TraceObjects,
  operationId: string,
  key: string,
  root: string,
) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const [owner] = await db
      .select({
        head: summaryColumn,
        user: agentOperations.userId,
        workspace: agentOperations.workspaceId,
        epoch: sql<number>`(${agentOperations.metadata}->'loop'->>'epoch')::int`,
        completedAt: agentOperations.completedAt,
      })
      .from(agentOperations)
      .where(and(recordable(operationId), unexpired()));
    if (
      !owner?.head ||
      archiveRoot(JSON.stringify([owner.workspace, owner.user]), operationId) !== root
    )
      return;
    const index = await TraceManifest.open(
      objects,
      root,
      owner.head.ref,
      operationId,
      owner.head.revision,
    );
    const row = index.archive;
    const before = unavailableSteps(row.missingReason);
    if (row.state !== 'ready' && !(row.state === 'incomplete' && before.length)) return;
    // Rare confirmed loss only. Never mark an adjacent batch unavailable.
    const lost = new Set(before);
    for (let n = 1; n <= row.coveredSeq; n += 128)
      for (const e of await index.range(n, Math.min(row.coveredSeq, n + 127)))
        if (e.objectKey === key) lost.add(e.seq - 1);
    if (lost.size === before.length) return;
    const missingReason = reasonFor([...lost].sort((a, b) => a - b));
    if (await publishRevision(db, index, { ...row, missingReason }, owner.completedAt, owner.epoch))
      return;
  }
}

function permanent(error: unknown) {
  if (!(error instanceof Error)) return false;
  if (
    error instanceof SegmentDigestError ||
    error.name === 'NoSuchKey' ||
    error.name === 'FileTooLargeError'
  )
    return true;
  const code = (error as NodeJS.ErrnoException).code ?? '';
  return (
    code === 'Z_BUF_ERROR' || code === 'ERR_BUFFER_TOO_LARGE' || code.startsWith('ZSTD_error_')
  );
}

export async function readPublishedSegment(
  db: LobeChatDatabase,
  objects: TraceObjects,
  operationId: string,
  key: string,
  root: string,
) {
  try {
    return await readSegment(objects, key, root);
  } catch (error) {
    if (!permanent(error)) throw error;
    return hostPhase('trace.integrity', async () => {
      await reportLoss(db, objects, operationId, key, root);
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'A stored trace segment is missing or corrupt',
      });
    });
  }
}
