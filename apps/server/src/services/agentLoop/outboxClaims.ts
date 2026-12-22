import { and, asc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';

import { agentLoopOutbox, agentOperations, dueQueue } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { pendingEvent, watchEvent } from './delivery';
import { loopState } from './state';

type Queue = 'delivery' | 'external-usage' | 'signal';
export const outboxBatchSizes = { 'delivery': 32, 'external-usage': 8, 'signal': 4 } as const;

// Inserts and retry leases use PostgreSQL time. A host clock skew must
// neither advance a lease nor hide an already due settlement.
export function dueDeliveries(
  db: Pick<LobeChatDatabase, 'select'>,
  deploymentId: string,
  queue: Queue,
) {
  return db
    .select({
      id: agentLoopOutbox.id,
      handoff: agentLoopOutbox.handoff,
      // A scalar PK lookup keeps PostgreSQL from hashing the entire op index
      // to satisfy an EXISTS under LIMIT.
      exists: sql<boolean>`coalesce((select true from ${agentOperations} where ${agentOperations.id}=${agentLoopOutbox.turnId}),false)`,
      kind: agentLoopOutbox.kind,
      eventId: agentLoopOutbox.eventId,
      turnId: agentLoopOutbox.turnId,
      generation: agentLoopOutbox.generation,
      acceptedSeq: agentLoopOutbox.acceptedSeq,
    })
    .from(agentLoopOutbox)
    .where(
      and(
        eq(agentLoopOutbox.deploymentId, deploymentId),
        isNull(agentLoopOutbox.ackAt),
        eq(dueQueue(agentLoopOutbox), queue),
        lte(agentLoopOutbox.nextAt, sql`now()`),
      ),
    )
    .orderBy(asc(agentLoopOutbox.nextAt), asc(agentLoopOutbox.id))
    .limit(outboxBatchSizes[queue])
    .for('update', { skipLocked: true });
}

/** A short retry lease. No row lock spans a network call. Expired claims
 * are retried with their original event IDs. */
export async function claimBatch(db: LobeChatDatabase, deploymentId: string, queue: Queue) {
  return db.transaction(async (tx) => {
    const batch = await dueDeliveries(tx, deploymentId, queue);
    if (batch.length)
      await tx
        .update(agentLoopOutbox)
        .set({
          attempts: sql`${agentLoopOutbox.attempts}+1`,
          nextAt: sql`now() + interval '1 second' * least(120, 10 * power(2, least(${agentLoopOutbox.attempts},4)))`,
        })
        .where(
          inArray(
            agentLoopOutbox.id,
            batch.map((item) => item.id),
          ),
        );

    return { batch, more: batch.length === outboxBatchSizes[queue] };
  });
}

// Compatibility with the first single-model worker protocol. The JSON
// containment predicate uses the existing GIN index. Process one ordered
// page per tick, with the guard and all new obligations in one transaction.
// A second replica can safely replay it without postponing a watch.
export async function adoptPendingPage(db: LobeChatDatabase, deploymentId: string, after = '') {
  return db.transaction(async (tx) => {
    const rows = await pendingOperations(tx, deploymentId, after);
    const events: (typeof agentLoopOutbox.$inferInsert)[] = [];
    for (const row of rows) {
      const state = loopState(row, deploymentId);
      if (!state) continue;
      if (state.phase === 'committed') events.push(pendingEvent(row.id, state, 'settle'));
      else {
        if (state.phase === 'queued') events.push(pendingEvent(row.id, state, 'start'));
        else if (state.stopRequested && state.claimId)
          events.push(pendingEvent(row.id, state, 'stop'));
        events.push(watchEvent(row.id, state));
      }
    }
    if (events.length) await tx.insert(agentLoopOutbox).values(events).onConflictDoNothing();
    return rows.length === size ? rows.at(-1)!.id : undefined;
  });
}

const size = 32;
export function pendingOperations(
  tx: Pick<LobeChatDatabase, 'select'>,
  deploymentId: string,
  after = '',
) {
  return tx
    .select({
      id: agentOperations.id,
      metadata: sql<
        Record<string, unknown>
      >`jsonb_build_object('loop',${agentOperations.metadata}->'loop')`,
    })
    .from(agentOperations)
    .where(
      and(
        after ? gt(agentOperations.id, after) : undefined,
        sql`${agentOperations.id} LIKE 'op\\_go\\_%'`,
        sql`${agentOperations.metadata} @> ${JSON.stringify({ loop: { deploymentId, pending: true } })}::jsonb`,
        sql`not coalesce(jsonb_exists(${agentOperations.metadata}->'loop','branchId'),false)`,
      ),
    )
    .orderBy(asc(agentOperations.id))
    .limit(size)
    .for('update');
}
