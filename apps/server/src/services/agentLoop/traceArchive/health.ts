import { TRPCError } from '@trpc/server';
import { and, asc, eq, gt, sql } from 'drizzle-orm';

import {
  agentLoopTraceArchives as archives,
  agentLoopTraceSteps as steps,
  agentLoopTraceVersions as versions,
  agentOperations,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { hostPhase } from '@/server/utils/loopHostObservation';

import { archiveRoot, readSegment, SegmentDigestError, type TraceObjects } from './codec';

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
async function indexedSteps(db: LobeChatDatabase, operationId: string, key: string) {
  const rows = await db
    .select({ seq: steps.seq })
    .from(steps)
    .where(and(eq(steps.operationId, operationId), eq(steps.objectKey, key)))
    .orderBy(asc(steps.seq));
  return rows.map((row) => row.seq - 1);
}

// Called only after verifying a new GET on the exact immutable object
// and checking every step digest under the archive lock. Repacking the
// same steps into a different object does not heal the original index.
export async function repairedReason(
  db: LobeChatDatabase,
  operationId: string,
  key: string,
  reason: string | null,
) {
  const missing = unavailableSteps(reason);
  if (!missing.length) return reason;
  const fixed = new Set(await indexedSteps(db, operationId, key));
  return reasonFor(missing.filter((index) => !fixed.has(index)));
}

async function reportLoss(db: LobeChatDatabase, operationId: string, key: string, root: string) {
  await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({
        user: agentOperations.userId,
        workspace: agentOperations.workspaceId,
        deployment: sql<string>`${agentOperations.metadata}->'loop'->>'deploymentId'`,
      })
      .from(agentOperations)
      .where(
        and(
          eq(agentOperations.id, operationId),
          sql`${agentOperations.metadata}->'loop'->>'tracePolicy' = 'full'`,
        ),
      )
      .for('share');
    if (!owner || archiveRoot(JSON.stringify([owner.workspace, owner.user]), operationId) !== root)
      return;
    const [row] = await tx
      .select()
      .from(archives)
      .where(
        and(
          eq(archives.operationId, operationId),
          eq(archives.deploymentId, owner.deployment),
          gt(archives.expiresAt, new Date()),
        ),
      )
      .for('update');
    if (!row) return;
    const before = unavailableSteps(row.missingReason);
    if (row.state !== 'ready' && !(row.state === 'incomplete' && before.length)) return;
    const lost = await indexedSteps(tx as unknown as LobeChatDatabase, operationId, key);
    const gaps = [...new Set([...before, ...lost])].sort((a, b) => a - b);
    if (gaps.length === before.length) return;
    const revision = row.revision + 1;
    await tx
      .update(archives)
      .set({
        state: 'incomplete',
        revision,
        missingReason: reasonFor(gaps),
        retryAt: null,
        updatedAt: new Date(),
      })
      .where(eq(archives.operationId, operationId));
    await tx
      .insert(versions)
      .values({ operationId, revision, coveredSeq: row.coveredSeq, state: 'incomplete' });
  });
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
      await reportLoss(db, operationId, key, root);
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'A stored trace segment is missing or corrupt',
      });
    });
  }
}
