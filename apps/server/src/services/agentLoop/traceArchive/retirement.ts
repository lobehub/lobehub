import { and, eq, isNull, sql } from 'drizzle-orm';

import { agentLoopTraceArchives as archives, agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { loopAccessNotRevoked } from '@/database/utils/operationSource';

import type { TraceObjects } from './codec';

/**
 * Trash is reversible. Only hard deletion and durable access loss retire
 * private uploads. Caller-facing reads separately check live sources and ACL.
 */
export const canRetainTrace = () => and(isNull(op.sourceDeletedAt), loopAccessNotRevoked());

/**
 * A delete can win after the upload starts, even after the expiry sweep has
 * removed the prefix. Never delete a shared immutable key on an ordinary
 * retry, publication conflict or temporary database error.
 */
export async function discardRetiredUpload(
  db: LobeChatDatabase,
  operationId: string,
  objects: TraceObjects,
  key: string,
) {
  const [owner] = await db
    .select({
      retain: sql<boolean>`(${canRetainTrace()})`,
      deployment: sql<string>`${op.metadata}->'loop'->>'deploymentId'`,
      epoch: sql<number>`(${op.metadata}->'loop'->>'epoch')::int`,
    })
    .from(op)
    .where(eq(op.id, operationId));
  if (owner?.retain) return;
  try {
    await objects.deleteFile(key);
  } catch (error) {
    // A first append can race a purge before there was an index row to expire.
    // Keep the same owner and deployment for a bounded prefix cleanup retry.
    if (!owner?.deployment || !owner.epoch) throw error;
    const expiresAt = new Date();
    await db
      .insert(archives)
      .values({
        operationId,
        epoch: owner.epoch,
        deploymentId: owner.deployment,
        state: 'expired',
        expiresAt,
      })
      .onConflictDoUpdate({
        target: archives.operationId,
        set: { expiresAt },
        setWhere: eq(archives.deploymentId, owner.deployment),
      });
  }
}
