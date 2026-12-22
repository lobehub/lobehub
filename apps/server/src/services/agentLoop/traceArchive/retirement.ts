import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';

import { agentLoopOutbox as jobs, agentOperations as op, dueQueue } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { FileS3 } from '@/server/modules/S3';

import { type TraceObjects } from './codec';
import { purgeTracePage } from './purge';
import { canRetainTrace, publishEvent, summaryColumn } from './registry';

export async function discardRetiredUpload(
  db: LobeChatDatabase,
  operationId: string,
  objects: TraceObjects,
  key: string,
) {
  const [owner] = await db
    .select({ retain: sql<boolean>`(${canRetainTrace()})`, head: summaryColumn })
    .from(op)
    .where(eq(op.id, operationId));
  if (owner?.retain && (!owner.head || owner.head.expiresAt > Date.now())) return;
  await db
    .update(jobs)
    .set({ nextAt: sql`now()` })
    .where(and(eq(jobs.turnId, operationId), eq(jobs.kind, 'purge'), isNull(jobs.ackAt)));
  // The pre-registered prefix is retried even if an object delete fails.
  await objects.deleteFile(key).catch(() => {});
}

type Storage = Pick<TraceObjects, 'deleteFile' | 'listFileKeys'>;
export async function retireTraces(db: LobeChatDatabase, deployment: string, storage?: Storage) {
  const ready = and(
    eq(jobs.deploymentId, deployment),
    eq(jobs.kind, 'purge'),
    isNull(jobs.ackAt),
    eq(dueQueue(jobs), 'purge'),
    lte(jobs.nextAt, sql`now()`),
  );
  const batch = await db.select().from(jobs).where(ready).orderBy(asc(jobs.nextAt)).limit(16);
  let more = batch.length === 16;
  for (const job of batch) {
    const h = job.handoff;
    if (h?.kind !== 'purge') continue;
    const id = job.turnId;
    try {
      const claim = await db.transaction(async (tx) => {
        // Lock the op first, just like publication. A source deletion cannot
        // remove this job even if it cascades through the entire workspace.
        const [row] = await tx
          .select({
            head: summaryColumn,
            retain: sql<boolean>`(${canRetainTrace()})`,
            deployment: sql<string>`${op.metadata}->'loop'->>'deploymentId'`,
            traceS3Key: op.traceS3Key,
          })
          .from(op)
          .where(eq(op.id, id))
          .for('update');
        const expiry = Math.min(h.expiresAt, row?.head?.expiresAt ?? Infinity);
        const expired = expiry <= Date.now();
        const purge = !!h.recheckAt || expired || !row?.retain;
        const [locked] = await tx
          .update(jobs)
          .set({
            attempts: job.attempts + 1,
            ...(purge && { handoff: { ...h, expiresAt: Math.min(expiry, Date.now()) } }),
            nextAt: purge
              ? sql`now()+interval '2 minutes'`
              : new Date(Math.min(expiry, Date.now() + 300_000)),
          })
          .where(and(ready, eq(jobs.id, job.id), eq(jobs.attempts, job.attempts)))
          .returning({ id: jobs.id });
        if (!locked || !purge) return false;
        if (!h.recheckAt) {
          if (row?.deployment === deployment) {
            await tx
              .update(op)
              .set({
                metadata: sql`${op.metadata}-'loopTrace'`,
                ...(row.traceS3Key?.startsWith(h.prefix) && { traceS3Key: null }),
              })
              .where(eq(op.id, id));
          }
          await publishEvent(tx, deployment, id, {
            revision: row?.head?.revision ?? 0,
            state: 'expired',
            event: expired ? 'expired' : 'revoked',
          });
        }
        return true;
      });
      if (!claim) continue;
      const owned = and(eq(jobs.id, job.id), eq(jobs.attempts, job.attempts + 1));
      storage ??= new FileS3();
      let empty = false;
      try {
        empty = await purgeTracePage(storage, h.prefix);
      } catch (error) {
        await db
          .update(jobs)
          .set({ nextAt: sql`now()` })
          .where(owned);
        throw error;
      }
      if (!empty) {
        more = true;
        await db
          .update(jobs)
          .set({ nextAt: sql`now()` })
          .where(owned);
      } else if (!h.recheckAt) {
        // Keep a hashed prefix through the longest allowed in-flight upload.
        const recheckAt = Date.now() + 3600_000;
        await db
          .update(jobs)
          .set({
            nextAt: new Date(recheckAt),
            handoff: { ...h, expiresAt: Math.min(h.expiresAt, Date.now()), recheckAt },
          })
          .where(owned);
      } else if (h.recheckAt <= Date.now()) await db.delete(jobs).where(owned);
      else
        await db
          .update(jobs)
          .set({ nextAt: new Date(h.recheckAt) })
          .where(owned);
    } catch {
      console.warn('[AgentLoop] Trace retirement deferred');
    }
  }
  return more;
}
