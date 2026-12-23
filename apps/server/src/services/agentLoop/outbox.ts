import { Code, ConnectError } from '@connectrpc/connect';

import { getServerDB } from '@/database/core/db-adaptor';
import type { LobeChatDatabase } from '@/database/type';
import { registerLoopDeletion } from '@/database/utils/loopDeletion';
import { type LoopDeployment, readLoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { AiAgentService } from '../aiAgent';
import { drainAdapterReceipts } from './actions';
import { drainAdmissions } from './admission';
import { cancelChildren, cancelExpiredChild, deliverChild, launchChild } from './childRuns';
import { startQueuePoll } from './cleanupSchedule';
import { deliverDeadline } from './deadlines';
import { drainDeletedTurns, prepareDeletion } from './deletion';
import { bindRuntime } from './execution';
import { drainFollowUps } from './followUps';
import { deliverCompletion } from './hostHooks';
import { reconcileParents } from './operationUsage';
import { reconcileStarts, repairDecisions } from './outboxClaims';
import { drainSignals } from './signals';
import { cancelToolSessions, drainToolSessions } from './toolSessions/resume';
import { TurnStore } from './turnStore';
import { acknowledge, claim, type Pending, retry } from './work';

const intervalMs = 5000;
const leaseMs = 120000;

async function runEvent(db: LobeChatDatabase, deployment: LoopDeployment, event: Pending) {
  const store = new TurnStore(db, deployment);
  try {
    if (event.kind === 'deadline')
      await deliverDeadline(db, deployment, event.turnId, event.handoff ?? null);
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
    } else if (event.kind === 'settle') await store.settle(event.turnId);
    else if (event.kind === 'retire') await store.retireClosed(event.turnId);
    else if (event.kind === 'followUp') await drainFollowUps(db, event.turnId);
    else if (event.kind === 'final') await reconcileParents(db, event.turnId);
    else throw new Error('Unknown turn delivery');
    await acknowledge(db, event);
  } catch (error) {
    if (error instanceof ConnectError && error.code === Code.NotFound) {
      await acknowledge(db, event);
      return;
    }
    await retry(db, event);
    console.warn('[AgentLoop] Recovery deferred', { eventId: event.eventId });
  }
}

async function drainInteractive(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  queue: 'settlement' | 'delivery',
) {
  const capacity = queue === 'delivery' ? 32 : 16;
  const batch = await claim(db, queue, capacity, leaseMs);
  for (const event of batch) await runEvent(db, deployment, event);
  return batch.length === capacity;
}

/** Run one delivery now, unless the poller or another host already took it. */
export async function deliverEvent(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  eventId: string,
) {
  const [event] = await claim(db, 'delivery', 1, leaseMs, turnId, eventId);
  if (event) await runEvent(db, deployment, event);
}

function recoveryQueues(db: LobeChatDatabase, deployment: LoopDeployment) {
  bindRuntime(db, deployment);
  return {
    interactive: () => drainInteractive(db, deployment, 'delivery'),
    settlements: () => drainInteractive(db, deployment, 'settlement'),
    starts: () => reconcileStarts(db, deployment),
    waiting: () => reconcileStarts(db, deployment, true),
    receipts: () => drainAdapterReceipts(db, deployment),
    approvals: () => repairDecisions(db, deployment),
    signals: () => drainSignals(db, deployment),
    tools: () => drainToolSessions(db, deployment),
    deletion: () => drainDeletedTurns(db, deployment),
    reservations: () => drainAdmissions(db, deployment.LOOP_DEPLOYMENT_ID),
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
  registerLoopDeletion((tx, scope) => prepareDeletion(tx, scope, deployment));
  const db = await getServerDB();
  if (started) return;
  started = true;
  for (const [queue, run] of Object.entries(recoveryQueues(db, deployment))) {
    startQueuePoll(
      run,
      () => console.warn('[AgentLoop] Recovery deferred', { queue }),
      queue === 'waiting' ? 300000 : intervalMs,
    );
  }
}
