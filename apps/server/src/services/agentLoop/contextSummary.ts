import { Code, ConnectError } from '@connectrpc/connect';
import { loopContextSchema, loopContextSummarySchema } from '@lobechat/types';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { ContextEstimate, Route } from '@/server/modules/AgentLoop/proto/plan_pb';

import { loadActions } from './actionState';
import { parkedContext, recentAttempts } from './contextAttempts';
import { contextService, viewService } from './delivery';
import { loadSpine } from './history';
import { type LockedTurn, revoked, type Scope } from './state';
import { readPlan, readTurn } from './transaction';
import { authorizeProjection } from './views';

function count(value: bigint) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new ConnectError('Invalid context count', Code.OutOfRange);
  return Number(value);
}

export function publicEstimate(estimate: ContextEstimate, route?: Route) {
  const input = count(estimate.input),
    budget = count(estimate.budget);
  const receipt = estimate.manualCompaction;
  const manualCompaction = receipt?.messageCount
    ? {
        firstMessageId: receipt.firstMessageId,
        lastMessageId: receipt.lastMessageId,
        messageCount: receipt.messageCount,
        beforeTokens: count(receipt.beforeTokens),
        afterTokens: count(receipt.afterTokens),
      }
    : undefined;
  return loopContextSchema.parse({
    model: estimate.model,
    provider: estimate.provider,
    input,
    rawInput: manualCompaction?.beforeTokens ?? input,
    manualCompaction,
    budget,
    window: count(estimate.window),
    reserved: count(estimate.reserved),
    remaining: budget - input,
    overage: Math.max(0, input - budget),
    estimated: true,
    estimator: estimate.estimator,
    unknown: estimate.unknown,
    media: count(estimate.media),
    pendingActions: estimate.pendingActions,
    compression: estimate.compression,
    // The worker compares the effective budget with the configured threshold.
    // Keep the independent input limit and output reservation out of this difference.
    compressionThreshold: route
      ? Math.min(budget, count(route.compressionThreshold ?? estimate.budget))
      : undefined,
    safetyMargin: route ? count(route.safetyMargin) : undefined,
    sections: estimate.sections.map(({ id, label, estimated, tokens }) => ({
      id,
      label,
      estimated,
      tokens: count(tokens),
    })),
  });
}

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

// No execution RPCs, retrieval, provider requests or writes. Preview uses
// the same compiler on a current, authorized spine. A change while building
// invalidates the response instead of mixing two branch revisions.
export async function contextSummary(turn: LockedTurn, deployment: LoopDeployment, caller: Scope) {
  if ((await authorizeProjection(turn, caller)) !== 'owner') revoked();
  const { db, row, state } = turn;
  const plan = await readPlan(turn);
  const operationId = row.id;
  const historyRev = BigInt(state.historyRev);
  const generation = BigInt(state.generation);
  const active = state.phase !== 'committed';
  const messages = await loadSpine(turn, plan, active ? undefined : state.tailMessageId);
  const pending = await loadActions(turn, true);
  const parked = state.phase === 'parked' ? await parkedContext(turn) : undefined;
  const live =
    active && state.phase !== 'parked'
      ? await viewService(deployment)
          .getSnapshot({
            operationId,
            workerId: state.checkpointStoreId ? state.workerId : undefined,
            scope: 'owner',
            userId: caller.userId,
            workspaceId: row.workspaceId ?? '',
            generation,
            historyRev,
            epoch: BigInt(state.epoch),
          })
          .catch(() => undefined)
      : undefined;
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
  const timeline = await recentAttempts(turn);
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
    preview: publicEstimate(estimate, plan.route),
    last: liveLast ?? parkedLast ?? lastAttempt(state.contextJson),
  });
}
