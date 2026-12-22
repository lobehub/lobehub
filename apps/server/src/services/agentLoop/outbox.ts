import { getServerDB } from '@/database/core/db-adaptor';
import type { LobeChatDatabase } from '@/database/type';
import { type LoopDeployment, readLoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { AiAgentService } from '../aiAgent';
import { drainAdmissions } from './admission';
import { cancelChildren, cancelExpiredChild, deliverChild, launchChild } from './childRuns';
import { startDeletedTurnCleanup } from './cleanup';
import { startQueuePoll } from './cleanupSchedule';
import { publishControl, reconcileControls } from './controlReceipt';
import { deliverDeadline } from './deadlines';
import { acknowledge, deliver } from './delivery';
import { deliverExternalUsage } from './external/usage';
import { deliverCompletion } from './hostHooks';
import { drainLegacyQueue } from './legacyQueue';
import { adoptPendingPage, claimBatch } from './outboxClaims';
import { drainSignals } from './signals';
import { deleteSnapshot } from './snapshotRegistry';
import { startSuccessor } from './successor';
import { cancelToolSessions, drainToolSessions } from './toolSessions/resume';
import { drainLoopTraces } from './trace';
import { scheduleArchiveCheck } from './traceArchive/reconcile';
import { TurnStore } from './turnStore';

const intervalMs = 5000;

// Keep billing independent from interactive work. Both live and retired
// receipts are eligible; the source is rechecked when applying each version.
export async function drainUsage(db: LobeChatDatabase, deploymentId: string) {
  const { batch, more } = await claimBatch(db, deploymentId, 'external-usage');
  for (const event of batch) {
    try {
      await deliverExternalUsage(db, deploymentId, event);
    } catch {
      console.warn('[AgentLoop] Usage deferred', { eventId: event.eventId });
    }
  }
  return more;
}

async function drainInteractive(db: LobeChatDatabase, deployment: LoopDeployment) {
  const store = new TurnStore(db, deployment);
  const { batch, more } = await claimBatch(db, deployment.LOOP_DEPLOYMENT_ID, 'delivery');
  for (const event of batch) {
    try {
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
  return more;
}

function recoveryQueues(db: LobeChatDatabase, deployment: LoopDeployment) {
  return {
    interactive: () => drainInteractive(db, deployment),
    usage: () => drainUsage(db, deployment.LOOP_DEPLOYMENT_ID),
    signals: () => drainSignals(db, deployment),
    tools: () => drainToolSessions(db, deployment),
    reservations: () => drainAdmissions(db, deployment.LOOP_DEPLOYMENT_ID),
    traces: () => drainLoopTraces(db, deployment),
    // The indexed PG retry queue remains available during a Redis outage.
    controls: () => reconcileControls(db, deployment).catch(() => undefined),
  };
}

// Single pass for callers that own their scheduling.
export async function drainOutbox(db: LobeChatDatabase, deployment: LoopDeployment) {
  const results = await Promise.allSettled(
    Object.values(recoveryQueues(db, deployment)).map((run) => run()),
  );
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}

let started = false;
export async function startLoopOutbox(env: Record<string, string | undefined>) {
  const deployment = readLoopDeployment(env);
  if (!deployment || started) return;
  const db = await getServerDB();
  if (started) return;
  started = true;
  startDeletedTurnCleanup(db, deployment.LOOP_DEPLOYMENT_ID);
  // Slow object storage must not delay interactive recovery. A full queue
  // only accelerates its own timer, never the other queues or Redis probes.
  for (const [queue, run] of Object.entries(recoveryQueues(db, deployment))) {
    startQueuePoll(run, () => console.warn('[AgentLoop] Recovery deferred', { queue }), intervalMs);
  }
  let cursor: string | undefined = '';
  startQueuePoll(
    async () => {
      cursor = await adoptPendingPage(db, deployment.LOOP_DEPLOYMENT_ID, cursor);
      return cursor === undefined ? ('done' as const) : true;
    },
    () => console.warn('[AgentLoop] Legacy adoption deferred'),
    intervalMs,
  );
}
