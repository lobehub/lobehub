import { Code, ConnectError } from '@connectrpc/connect';
import { loopContextSchema, loopContextSummarySchema } from '@lobechat/types';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { loadActions } from './actionState';
import { compactionPoint } from './compactionPolicy';
import { parkedContext, recentAttempts } from './contextAttempts';
import { publicEstimate } from './contextEstimate';
import { contextService, viewService } from './delivery';
import { frozenContext } from './frozenContext';
import { loadSpine, turnHistory } from './loadSpine';
import { previewContext } from './previewContext';
import { type LockedTurn, revoked, type Scope } from './state';
import { readPlan, readTurn } from './transaction';
import { authorizeProjection } from './views';

export { publicEstimate } from './contextEstimate';

function lastAttempt(json?: string) {
  if (!json) return;
  try {
    const context = loopContextSchema.safeParse(JSON.parse(json)).data;
    if (context?.disposition !== 'sent' && context?.disposition !== 'rejected') return;
    return context;
  } catch {
    return;
  }
}

async function checkCurrent(turn: LockedTurn, deployment: LoopDeployment, caller: Scope) {
  const {
    db,
    state,
    row: { id: operationId },
  } = turn;
  const current = await readTurn(db, deployment, operationId);
  if ((await authorizeProjection(current, caller)) !== 'owner') revoked();
  if (
    current.state.historyRev !== state.historyRev ||
    current.state.attemptId !== state.attemptId ||
    current.state.epoch !== state.epoch ||
    current.state.acceptedSeq !== state.acceptedSeq ||
    current.state.generation !== state.generation ||
    current.state.workerId !== state.workerId ||
    current.state.phase !== state.phase
  )
    throw new ConnectError('Context changed, refresh the preview', Code.Aborted);
}

// No execution RPCs, retrieval, provider requests or writes. Preview uses
// the same compiler on a current, authorized spine. A change while building
// invalidates the response instead of mixing two branch revisions.
export async function contextSummary(turn: LockedTurn, deployment: LoopDeployment, caller: Scope) {
  if ((await authorizeProjection(turn, caller)) !== 'owner') revoked();
  const { db, row, state } = turn;
  const operationId = row.id;
  const historyRev = BigInt(state.historyRev);
  const generation = BigInt(state.generation);
  const active = state.phase !== 'committed';
  const plan = await readPlan(turn).catch((error) => {
    if (
      !active &&
      error instanceof ConnectError &&
      [Code.FailedPrecondition, Code.NotFound].includes(error.code)
    )
      return;
    throw error;
  });
  if (!plan) {
    // The execution lease and private snapshot may be retired while the
    // conversation is still available. Reauthorize a fresh, scoped estimate
    // of the selected branch without attempting to restore private data.
    const { topicId, agentId, model, provider, threadId } = row;
    if (!topicId || !agentId || !model || !provider) revoked();
    const preview = await previewContext(db, deployment, caller, {
      agentId,
      model,
      provider,
      topicId,
      threadId: threadId ?? undefined,
      parentMessageId: state.tailMessageId,
    });
    await checkCurrent(turn, deployment, caller);
    return loopContextSummarySchema.parse({
      operationId,
      turnId: operationId,
      generation: state.generation,
      historyRev: state.historyRev,
      preview,
      attempts: [],
      moreAttempts: false,
    });
  }
  const [messages, pending, parked, timeline, live] = await Promise.all([
    active
      ? turnHistory(turn, plan).then((history) => history.messages)
      : loadSpine(turn, plan, state.tailMessageId),
    loadActions(turn, true),
    state.phase === 'parked' ? parkedContext(turn) : undefined,
    recentAttempts(turn),
    active && state.phase !== 'parked'
      ? viewService(deployment)
          .getSnapshot({
            operationId,
            workerId: state.workerId,
            scope: 'owner',
            userId: caller.userId,
            workspaceId: row.workspaceId ?? '',
            generation,
            historyRev,
            epoch: BigInt(state.epoch),
          })
          .catch(() => undefined)
      : undefined,
  ]);
  const estimate = await contextService(deployment).preview({
    operationId,
    plan,
    historyRev,
    messages,
    pendingActions: pending.length,
    unknown: active ? ['uncommitted_tail'] : [],
  });
  if (
    !plan.route ||
    estimate.operationId !== operationId ||
    estimate.generation !== generation ||
    estimate.historyRev !== historyRev ||
    estimate.provider !== plan.route.provider ||
    estimate.model !== plan.route.model
  )
    throw new ConnectError('Mismatched context projection', Code.FailedPrecondition);
  await checkCurrent(turn, deployment, caller);
  const compression = frozenContext(plan)?.compression;
  const liveLast =
    live &&
    !live.invalidated &&
    live.operationId === operationId &&
    live.scope === 'owner' &&
    live.epoch === BigInt(state.epoch) &&
    live.generation === generation &&
    live.historyRev === historyRev
      ? lastAttempt(live.contextJson)
      : undefined;
  const parkedLast =
    parked?.disposition === 'sent' || parked?.disposition === 'rejected' ? parked : undefined;
  return loopContextSummarySchema.parse({
    ...timeline,
    operationId,
    turnId: operationId,
    generation: state.generation,
    historyRev: state.historyRev,
    preview: publicEstimate(
      estimate,
      plan.route,
      compression && compactionPoint(compression, messages),
    ),
    last: liveLast ?? parkedLast ?? lastAttempt(state.contextJson),
  });
}
