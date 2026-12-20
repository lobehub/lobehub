import type { LoopCleanupKind } from '@lobechat/types';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { agentLoopCleanup as jobs } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { FileS3 } from '@/server/modules/S3';

import { cleanupBatchSize, startCleanupPoll } from './cleanupSchedule';
import { deliverAcceptedUsage } from './external/usage';
import { purgeTracePage } from './traceArchive/export';

type Storage = Parameters<typeof purgeTracePage>[0];

// The deletion transaction copied each unacknowledged obligation once.
// Only the current lease can acknowledge a job. Remote calls continue
// to use the original idempotency keys.
async function claim(db: LobeChatDatabase, deployment: string, kind: LoopCleanupKind) {
  const due = db.$with('due_loop_cleanup').as(
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(eq(jobs.deploymentId, deployment), eq(jobs.kind, kind), lte(jobs.nextAt, sql`now()`)),
      )
      .orderBy(asc(jobs.nextAt), asc(jobs.id))
      .limit(cleanupBatchSize)
      .for('update', { skipLocked: true }),
  );
  return db
    .with(due)
    .update(jobs)
    .set({
      attempts: sql`${jobs.attempts}+1`,
      nextAt: sql`now()+interval '2 minutes' * power(2,least(${jobs.attempts},5))`,
    })
    .where(inArray(jobs.id, db.select({ id: due.id }).from(due)))
    .returning();
}

export async function drainDeletedTurns(
  db: LobeChatDatabase,
  deployment: string,
  kind: LoopCleanupKind,
  storage?: Storage,
) {
  const batch = await claim(db, deployment, kind);
  let objects = storage;
  let more = batch.length === cleanupBatchSize;
  for (const job of batch) {
    const owned = and(eq(jobs.id, job.id), eq(jobs.attempts, job.attempts));
    try {
      if (job.kind === 'trace') {
        if (!job.tracePrefix || !job.recheckAt) throw new Error('Missing archive locator');
        objects ??= new FileS3();
        const empty = await purgeTracePage(objects, job.tracePrefix);
        if (!empty) {
          more = true;
          await db
            .update(jobs)
            .set({ nextAt: sql`now()` })
            .where(owned);
          continue;
        }
        // A PUT may have started before the parent cascade but landed
        // after the first sweep. Keep only this anonymous prefix during
        // the grace period, then perform one final full sweep.
        const [deferred] = await db
          .update(jobs)
          .set({ nextAt: sql`${jobs.recheckAt}` })
          .where(and(owned, sql`${jobs.recheckAt}>now()`))
          .returning({ id: jobs.id });
        if (!deferred) await db.delete(jobs).where(owned);
        continue;
      }
      if (!job.userId || !job.turnId) throw new Error('Missing run owner');
      const scope = { userId: job.userId, operationId: job.turnId };
      if (job.kind === 'settle') {
        if (!job.reason) throw new Error('Missing terminal reason');
        if (job.releaseSlot) await releaseAgentRunSlot(job.userId, job.turnId);
        await settleAgentRunFee({
          ...scope,
          durationMs: job.durationMs ?? undefined,
          reason: job.reason,
        });
      } else if (job.kind === 'external-usage') {
        if (job.sourceSeq === null || !job.occurredAt) throw new Error('Missing usage evidence');
        await deliverAcceptedUsage(
          {
            ...scope,
            workspaceId: job.workspaceId,
            occurredAt: job.occurredAt,
            externalUsage: job.externalUsage,
          },
          job.sourceSeq,
          true,
        );
      } else throw new Error('Unsupported cleanup');
      await db.delete(jobs).where(owned);
    } catch {
      console.warn('[AgentLoop] Deleted turn cleanup deferred', { kind, attempt: job.attempts });
    }
  }
  return more;
}

// A stalled object store must not delay charge reconciliation or the
// normal admission and execution outbox. Poll only indexed due records.
export function startDeletedTurnCleanup(db: LobeChatDatabase, deployment: string) {
  for (const kind of ['trace', 'settle', 'external-usage'] as const) {
    startCleanupPoll(
      () => drainDeletedTurns(db, deployment, kind),
      () => console.warn('[AgentLoop] Deleted turn cleanup unavailable', { kind }),
    );
  }
}
