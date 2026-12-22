import { and, asc, eq, inArray, isNull, lt, lte, sql } from 'drizzle-orm';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { privateTask, taskWindow } from '@/database/models/agentTurn/tasks';
import {
  agentLoopOutbox as jobs,
  agentOperations as op,
  asyncTasks,
  dueQueue,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { detachMissingTurn } from '@/database/utils/loopBranch';
import { attachedOperationSource, hasLoopState } from '@/database/utils/operationSource';

import { cleanupBatchSize, startQueuePoll } from './cleanupSchedule';
import { retentionDays } from './traceArchive/revision';

const live = sql`coalesce((select ${attachedOperationSource()} and ${hasLoopState()} from ${op} where ${op.id}=${jobs.turnId}),false)`;

// The independent row exists BEFORE a cascade. Claim it briefly, then do
// external work without holding database locks. A newer receipt wins over
// both a delayed ACK and an already claimed retry.
async function claim(db: LobeChatDatabase, deployment: string) {
  const due = db.$with('due_loop_cleanup').as(
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.deploymentId, deployment),
          eq(dueQueue(jobs), 'bound'),
          isNull(jobs.ackAt),
          lte(jobs.nextAt, sql`now()`),
          eq(jobs.kind, 'admission'),
          sql`${jobs.handoff}->>'phase'='bound'`,
        ),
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
      nextAt: sql`now()+interval '2 minutes'*power(2,least(${jobs.attempts},5))`,
    })
    .where(inArray(jobs.id, db.select({ id: due.id }).from(due)))
    .returning({
      id: jobs.id,
      attempts: jobs.attempts,
      turnId: jobs.turnId,
      handoff: jobs.handoff,
      attached: sql<boolean>`${live}`,
    });
}

export async function drainDeletedTurns(db: LobeChatDatabase, deployment: string) {
  const batch = await claim(db, deployment);
  for (const job of batch) {
    const owned = and(eq(jobs.id, job.id), eq(jobs.attempts, job.attempts), isNull(jobs.ackAt));
    try {
      if (job.attached) {
        await db
          .update(jobs)
          .set({ attempts: 0, nextAt: sql`now()+interval '5 minutes'` })
          .where(owned);
        continue;
      }
      const h = job.handoff;
      if (h?.kind !== 'reservation' || h.phase !== 'bound')
        throw new Error('Missing bound admission');
      await detachMissingTurn(db, job.turnId, h);
      if (h.slotMode !== 'exempt') await releaseAgentRunSlot(h.userId, job.turnId);
      if (h.holdRequested && (!h.reason || h.durationMs === undefined)) {
        // No duration survived. Neither a charge nor a refund is justified.
        // Keep the original reservation key available for reconciliation.
        await db
          .update(jobs)
          .set({
            handoff: sql`${jobs.handoff} || '{"lastError":"TIMING_MISSING"}'::jsonb`,
            nextAt: sql`now()+interval '1 day'`,
          })
          .where(owned);
        console.warn('[AgentLoop] Missing interruption evidence', { job: job.id });
        continue;
      }
      await settleAgentRunFee({
        operationId: job.turnId,
        userId: h.userId,
        reason: h.reason ?? 'interrupted',
        durationMs: h.durationMs,
      });
      await db.update(jobs).set({ ackAt: new Date(), handoff: null }).where(owned);
    } catch {
      console.warn('[AgentLoop] Deleted turn cleanup deferred', { attempt: job.attempts });
    }
  }
  return batch.length === cleanupBatchSize;
}

// Completion keys remain available through the retry window. Publication
// cursors are retained longer than the longest valid snapshot. No private
// content is copied to the publication queue.
export async function pruneDeliveries(db: LobeChatDatabase, deployment: string) {
  const cutoff = new Date(Date.now() - Math.max(7, retentionDays() + 1) * 86_400_000);
  const done = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.deploymentId, deployment), lt(jobs.ackAt, cutoff)))
    .orderBy(jobs.ackAt)
    .limit(128)
    .for('update', { skipLocked: true });
  const cleared = await db.delete(jobs).where(inArray(jobs.id, done)).returning({ id: jobs.id });
  return cleared.length === 128;
}

const taskAttached = sql<boolean>`coalesce((select ${attachedOperationSource()} and ${hasLoopState()} from ${op} where ${op.id}=${asyncTasks.inferenceId}),false)`;

/** Bounded keyset repair for administrative deletes. Retain receipts in
 * trash, where restoration is still possible. Ordinary user and workspace
 * deletion already cascade to the original async tasks. */
export async function pruneDetached(db: LobeChatDatabase, after?: string) {
  const rows = await db
    .select({
      id: asyncTasks.id,
      attached: taskAttached,
    })
    .from(asyncTasks)
    .where(
      and(
        lt(asyncTasks.id, taskWindow.end),
        after ? sql`${asyncTasks.id}>${after}` : sql`${asyncTasks.id}>=${taskWindow.first}`,
      ),
    )
    .orderBy(asyncTasks.id)
    .limit(128);
  const removed = rows.filter((row) => !row.attached).map((row) => row.id);
  if (removed.length)
    await db
      .delete(asyncTasks)
      .where(and(privateTask(), inArray(asyncTasks.id, removed), sql`not ${taskAttached}`));
  return rows.length === 128 ? rows.at(-1)!.id : undefined;
}

// A single cursor per deployment bounds repair work across all replicas.
// Keep it in a short transaction so an interrupted page can be retried.
// Do not inspect the rest of the async task table, even on an empty system.
export async function repairPage(db: LobeChatDatabase, deploymentId: string) {
  const eventId = 'cleanup:detached';
  return db.transaction(async (tx) => {
    const key = and(eq(jobs.eventId, eventId), eq(jobs.deploymentId, deploymentId));
    const [page] = await tx
      .select({ id: jobs.id, handoff: jobs.handoff })
      .from(jobs)
      .where(and(key, eq(jobs.kind, 'repair'), lte(jobs.nextAt, sql`now()`)))
      .for('update', { skipLocked: true });
    if (!page) {
      await tx
        .insert(jobs)
        .values({
          turnId: 'cleanup',
          deploymentId,
          eventId,
          kind: 'repair',
          handoff: { kind: 'repair' },
          acceptedSeq: 0,
          generation: 0,
        })
        .onConflictDoNothing();
      return false;
    }
    const after = await pruneDetached(
      tx as unknown as LobeChatDatabase,
      page.handoff?.kind === 'repair' ? page.handoff.after : undefined,
    );
    await tx
      .update(jobs)
      .set({
        handoff: { kind: 'repair', after },
        nextAt: after ? sql`now()+interval '200 milliseconds'` : sql`now()+interval '6 hours'`,
      })
      .where(eq(jobs.id, page.id));
    return !!after;
  });
}

export function startDeletedTurnCleanup(db: LobeChatDatabase, deployment: string) {
  const failure = () => console.warn('[AgentLoop] Cleanup unavailable');
  startQueuePoll(() => drainDeletedTurns(db, deployment), failure);
  startQueuePoll(() => repairPage(db, deployment), failure);
  startQueuePoll(() => pruneDeliveries(db, deployment), failure);
}
