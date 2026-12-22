import { and, asc, eq, inArray, isNull, lte, notInArray, sql } from 'drizzle-orm';

import { getServerDB } from '@/database/core/db-adaptor';
import { agentLoopOutbox, agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { type LoopDeployment, readLoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { AiAgentService } from '../aiAgent';
import { drainAdmissions } from './admission';
import { cancelChildren, cancelExpiredChild, deliverChild, launchChild } from './childRuns';
import { startDeletedTurnCleanup } from './cleanup';
import { publishControl, reconcileControls } from './controlReceipt';
import { deliverDeadline } from './deadlines';
import { acknowledge, deliver, enqueue, scheduleWatch } from './delivery';
import { deliverExternalUsage } from './external/usage';
import { deliverCompletion } from './hostHooks';
import { drainLegacyQueue } from './legacyQueue';
import { deleteSnapshot } from './snapshotRegistry';
import { loopState } from './state';
import { startSuccessor } from './successor';
import { cancelToolSessions, drainToolSessions } from './toolSessions/resume';
import { drainLoopTraces } from './trace';
import { scheduleArchiveCheck } from './traceArchive/reconcile';
import { TurnStore } from './turnStore';

const intervalMs = 5000;

/** Claim a bounded batch with a short retry lease. No database lock spans a
 * network call. Expired claims are retried with their original event IDs. */
async function claimBatch(db: LobeChatDatabase, deploymentId: string) {
  return db.transaction(async (tx) => {
    // Inserts and retry leases use PostgreSQL time. A host clock skew must
    // neither advance a lease nor hide an already due settlement.
    const batch = await tx
      .select({
        id: agentLoopOutbox.id,
        handoff: agentLoopOutbox.handoff,
        exists: sql<boolean>`exists(select 1 from ${agentOperations} where ${agentOperations.id}=${agentLoopOutbox.turnId})`,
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
          notInArray(agentLoopOutbox.kind, [
            'session',
            'admission',
            'purge',
            'archive',
            'published',
            'repair',
          ]),
          lte(agentLoopOutbox.nextAt, sql`now()`),
        ),
      )
      .orderBy(asc(agentLoopOutbox.nextAt))
      .limit(32)
      .for('update', { skipLocked: true });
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
    return batch;
  });
}

export async function drainOutbox(db: LobeChatDatabase, deployment: LoopDeployment) {
  const store = new TurnStore(db, deployment);
  const batch = await claimBatch(db, deployment.LOOP_DEPLOYMENT_ID);
  for (const event of batch) {
    try {
      if (
        event.kind === 'archive' ||
        event.kind === 'published' ||
        event.kind === 'session' ||
        event.kind === 'admission' ||
        event.kind === 'purge'
      )
        continue;
      if (event.kind === 'snapshot') {
        if (event.handoff?.kind !== 'snapshot') throw new Error('Missing snapshot locator');
        await deleteSnapshot(db, deployment, event.id, event.turnId, event.handoff);
        continue;
      }
      if (event.kind === 'control') {
        if (event.handoff?.kind !== 'control') throw new Error('Invalid control receipt');
        await publishControl(db, deployment, event.turnId, event.handoff.head.ref);
        continue;
      }
      if (event.kind === 'external-usage') {
        await deliverExternalUsage(db, deployment.LOOP_DEPLOYMENT_ID, event);
        continue;
      }
      if (!event.exists) {
        await acknowledge(db, event);
        continue;
      }
      if (event.kind === 'deadline')
        await deliverDeadline(db, deployment, event.turnId, event.handoff);
      else if (event.kind === 'hook') await deliverCompletion(db, deployment, event.turnId);
      else if (event.kind === 'child-start')
        await launchChild(db, deployment, event.turnId, event.eventId, (scope, params) =>
          new AiAgentService(db, scope.userId, {
            workspaceId: scope.workspaceId ?? undefined,
            withholdGatewayToken: true,
          }).execAgent(params),
        );
      else if (event.kind === 'child-complete') await deliverChild(db, deployment, event.turnId);
      else if (event.kind === 'child-cancel')
        await cancelExpiredChild(db, deployment, event.turnId, event.eventId);
      else if (event.kind === 'cancel-children') {
        await cancelToolSessions(db, event.turnId);
        await cancelChildren(db, deployment, event.turnId);
      } else if (event.kind === 'settle') {
        await store.settle(event.turnId);
        await scheduleArchiveCheck(db, deployment.LOOP_DEPLOYMENT_ID, event.turnId);
      } else if (event.kind === 'legacy-queue') {
        await drainLegacyQueue(db, deployment, event.turnId, (scope, workspaceId) =>
          new AiAgentService(db, scope.userId, {
            workspaceId,
            withholdGatewayToken: true,
          }).startQueuedFollowUp({ operationId: event.turnId, scope }),
        );
      } else if (event.kind === 'followUp') {
        if (!(await startSuccessor(db, deployment, event.turnId, event.acceptedSeq))) continue;
      } else if (event.kind === 'watch') {
        if (!(await store.expire(event.turnId, event.generation))) continue;
      } else {
        await deliver(db, deployment, event.eventId);
        continue;
      }
      await acknowledge(db, event);
    } catch {
      console.warn('[AgentLoop] Recovery deferred', { eventId: event.eventId });
    }
  }
  await drainToolSessions(db, deployment);
  await drainAdmissions(db, deployment.LOOP_DEPLOYMENT_ID);
  await drainLoopTraces(db, deployment);
  // The indexed PG retry queue remains available during a Redis outage.
  await reconcileControls(db, deployment).catch(() => undefined);
}

/** One-time compatibility path for turns admitted by the first worker
 * protocol. Steady state uses only the indexed outbox and expiry tables. */
async function adoptPending(db: LobeChatDatabase, deployment: LoopDeployment) {
  const rows = await db
    .select({ id: agentOperations.id, metadata: agentOperations.metadata })
    .from(agentOperations)
    .where(
      and(
        sql`${agentOperations.id} LIKE 'op\\_go\\_%'`,
        sql`${agentOperations.metadata}->'loop'->>'deploymentId' = ${deployment.LOOP_DEPLOYMENT_ID}`,
        sql`${agentOperations.metadata}->'loop'->>'pending' = 'true'`,
        sql`not coalesce(jsonb_exists(${agentOperations.metadata}->'loop', 'branchId'), false)`,
      ),
    );
  for (const row of rows) {
    const state = loopState(row, deployment.LOOP_DEPLOYMENT_ID);
    if (!state) continue;
    if (state.phase === 'committed') await enqueue(db, row.id, state, 'settle');
    else if (state.phase === 'queued') await enqueue(db, row.id, state, 'start');
    else {
      if (state.stopRequested && state.claimId) await enqueue(db, row.id, state, 'stop');
      await scheduleWatch(db, row.id, state);
    }
  }
}

let started = false;
export async function startLoopOutbox(env: Record<string, string | undefined>) {
  const deployment = readLoopDeployment(env);
  if (!deployment || started) return;
  const db = await getServerDB();
  if (started) return;
  started = true;
  startDeletedTurnCleanup(db, deployment.LOOP_DEPLOYMENT_ID);
  let adopted = false;
  const run = async () => {
    try {
      if (!adopted) {
        await adoptPending(db, deployment);
        adopted = true;
      }
      await drainOutbox(db, deployment);
    } catch {
      console.warn('[AgentLoop] Recovery unavailable, retry scheduled');
    } finally {
      setTimeout(run, intervalMs).unref();
    }
  };
  await run();
}
