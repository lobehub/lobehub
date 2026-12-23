import { Code, ConnectError } from '@connectrpc/connect';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';
import { hostPhase } from '@/server/utils/loopHostObservation';

import { connection } from './execution';
import { findLaunch, UnrecoverableLaunchError } from './planProjection';
import {
  closedByHost,
  finalEventId,
  type LockedTurn,
  type LoopState,
  queueTimeoutMs,
  scopeKey,
  sha256,
} from './state';
import { schedule, type WorkKind } from './work';

export { contextService, viewService } from './runtimeClient';
export { acknowledge } from './work';

export const childStartPrefix = 'child-start:';
export const childCancelPrefix = 'child-cancel:';

export async function enqueueChild(
  { db, row, state }: LockedTurn,
  actionId: string,
  cancel = false,
) {
  await schedule(db, 'delivery', {
    turnId: row.id,
    acceptedSeq: state.acceptedSeq,
    generation: state.generation,
    eventId: (cancel ? childCancelPrefix : childStartPrefix) + actionId,
    kind: cancel ? 'child-cancel' : 'child-start',
    actionId,
  });
}

export function pendingEvent(
  turnId: string,
  state: LoopState,
  kind: WorkKind,
  seq = state.acceptedSeq,
) {
  const eventId = closedByHost(state)
    ? [turnId, kind, 'closed'].join(':')
    : kind === 'final'
      ? finalEventId(turnId)
      : [turnId, kind, state.generation, seq].join(':');
  return { acceptedSeq: seq, eventId, generation: state.generation, kind, turnId };
}

export async function enqueue(
  db: LobeChatDatabase,
  turnId: string,
  state: LoopState,
  kind: WorkKind,
  seq = state.acceptedSeq,
) {
  const event = pendingEvent(turnId, state, kind, seq);
  const sealed = state.phase === 'committed' && state.epoch > 0 && !closedByHost(state);
  // A stop cancels children at once. The commit cancels again, to catch a child
  // that started in between. The sequence can be the same for both, and the
  // execution store refuses one id with two different commit gates.
  if (sealed && kind === 'cancel-children') event.eventId += ':sealed';
  await schedule(
    db,
    kind === 'signal'
      ? 'signal'
      : kind === 'settle' || kind === 'retire'
        ? 'settlement'
        : 'delivery',
    event,
    kind === 'retire' ? Date.now() + 10000 : 0,
    sealed,
  );
  return event.eventId;
}

// Start is the sole dispatch path. Redis cannot make an operation runnable
// until the PostgreSQL transaction that owns the branch has committed.
export async function startTurn(db: LobeChatDatabase, deployment: LoopDeployment, turnId: string) {
  const { readTurn, assertStillAuthorized } = await import('./transaction');
  const turn = await readTurn(db, deployment, turnId);
  const { state, runtime } = turn;
  if (state.phase === 'committed' || runtime?.found) return;
  if (state.startPending) {
    // The callback lives only in the process that admitted the turn. Once that
    // process had ample time to run it, nothing can link or start this turn.
    if (Date.now() - turn.row.createdAt.getTime() < queueTimeoutMs) return;
    const { failHostStart } = await import('./unstarted');
    await failHostStart(db, deployment, turnId);
    return;
  }
  if (state.epoch) throw new Error('Cannot restart an acquired operation');
  const launch = turn.headVersion ? await findLaunch(db, turnId) : undefined;
  if (!launch) {
    // Keep ordinary delivery independent of the (much larger) compiler.
    const { recoverLaunch } = await import('./launchRecovery');
    return recoverLaunch(db, deployment, turnId, sendLaunch);
  }
  if (launch.branchId !== state.branchId || launch.causeId !== state.causeId)
    throw new UnrecoverableLaunchError('Launch ownership changed');
  try {
    await assertStillAuthorized(turn);
  } catch (error) {
    if (
      error instanceof ConnectError &&
      error.code === Code.PermissionDenied &&
      error.rawMessage === 'REVOKED'
    )
      throw new UnrecoverableLaunchError('Authorization revoked before launch');
    throw error;
  }
  return sendLaunch(turn, launch.plan);
}

async function sendLaunch({ db, row, state }: LockedTurn, plan: Plan) {
  if (
    state.epoch ||
    state.phase !== 'queued' ||
    state.causeId !== plan.causeId ||
    BigInt(state.generation) !== plan.generation
  )
    throw new UnrecoverableLaunchError('Launch identity changed');
  const { dispatch } = connection(db);
  const turnId = row.id;
  const event = pendingEvent(turnId, state, 'start');
  await hostPhase('turn.wake', () =>
    dispatch.start({
      digest: state.commandDigest,
      wake: {
        turnId,
        eventId: event.eventId,
        kind: 'start',
        acceptedSeq: 1n,
        generation: BigInt(state.generation),
        workspaceKey: sha256(scopeKey(row)),
        routeVersion: BigInt(state.gatewayRouteVersion ?? 1),
      },
      plan,
    }),
  );
}

export async function deliver(db: LobeChatDatabase, deployment: LoopDeployment, turnId: string) {
  try {
    await startTurn(db, deployment, turnId);
  } catch {
    console.warn('[AgentLoop] Start deferred to admission reconciliation', { turnId });
  }
}
