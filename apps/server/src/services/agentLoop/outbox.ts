import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';

import { getServerDB } from '@/database/core/db-adaptor';
import {
  agentLoopActions,
  agentLoopOutbox,
  agentLoopWaits,
  agentOperations,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { type LoopDeployment, readLoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { AiAgentService } from '../aiAgent';
import { expireAction } from './actions';
import { drainAdmissions } from './admission';
import { cancelChildren, cancelExpiredChild, deliverChild, launchChild } from './childRuns';
import { startDeletedTurnCleanup } from './cleanup';
import { acknowledge, deliver, enqueue, scheduleWatch } from './delivery';
import { deliverExternalUsage } from './external/usage';
import { deliverCompletion } from './hostHooks';
import { drainLegacyQueue } from './legacyQueue';
import { startResultStorage } from './resultObjects/maintenance';
import { loopState } from './state';
import { startSuccessor } from './successor';
import { cancelToolSessions, drainToolSessions } from './toolSessions/resume';
import { drainLoopTraces } from './trace';
import { scheduleArchiveCheck } from './traceArchive/reconcile';
import { withLockedTurn } from './transaction';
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

async function drainExpired(db: LobeChatDatabase, deployment: LoopDeployment) {
  const now = new Date();
  const waits = await db
    .select({
      turnId: agentLoopWaits.turnId,
      ids: agentLoopWaits.waitFor,
      epoch: agentLoopWaits.epoch,
    })
    .from(agentLoopWaits)
    .where(
      and(
        eq(agentLoopWaits.deploymentId, deployment.LOOP_DEPLOYMENT_ID),
        eq(agentLoopWaits.active, true),
        lte(agentLoopWaits.deadline, now),
      ),
    )
    .orderBy(agentLoopWaits.deadline)
    .limit(32);
  for (const item of waits)
    await withLockedTurn(db, deployment, item.turnId, async (turn) => {
      if (turn.state.phase === 'parked' && turn.state.epoch === item.epoch)
        await expireAction(turn, item.ids, true);
    });
  const actions = await db
    .select({ turnId: agentLoopActions.ownerTurn, id: agentLoopActions.id })
    .from(agentLoopActions)
    .innerJoin(agentOperations, eq(agentLoopActions.ownerTurn, agentOperations.id))
    .where(
      and(
        inArray(agentLoopActions.status, ['pending', 'approved', 'claimed']),
        lte(agentLoopActions.deadline, now),
        sql`${agentOperations.metadata}->'loop'->>'deploymentId' = ${deployment.LOOP_DEPLOYMENT_ID}`,
      ),
    )
    .orderBy(agentLoopActions.deadline)
    .limit(32);
  for (const { turnId, id } of actions)
    await withLockedTurn(db, deployment, turnId, (turn) => expireAction(turn, [id]));
}

export async function drainOutbox(db: LobeChatDatabase, deployment: LoopDeployment) {
  const store = new TurnStore(db, deployment);
  const batch = await claimBatch(db, deployment.LOOP_DEPLOYMENT_ID);
  for (const event of batch) {
    try {
      if (event.kind === 'external-usage') {
        await deliverExternalUsage(db, deployment.LOOP_DEPLOYMENT_ID, event);
        continue;
      }
      if (event.kind === 'hook') await deliverCompletion(db, deployment, event.turnId);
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
  await drainExpired(db, deployment);
  await drainAdmissions(db, deployment.LOOP_DEPLOYMENT_ID);
  await drainLoopTraces(db, deployment);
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
  startResultStorage(db, deployment.LOOP_DEPLOYMENT_ID);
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
