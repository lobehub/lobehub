import { create, toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { AgentRuntimeErrorType, type LoopContext, loopContextSchema } from '@lobechat/types';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { retireDrafts } from '@/database/models/agentTurn/drafts';
import { expireTools, toolRequests } from '@/database/models/agentTurn/toolRequests';
import { releaseWait } from '@/database/models/agentTurn/waits';
import { TopicModel } from '@/database/models/topic';
import { agentLoopOutbox, agentOperations } from '@/database/schemas';
import { branchHead, writeBranch } from '@/database/utils/loopBranch';
import { type ModelResult, ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { freezeSettlement } from './admission';
import { parseUsage, summarizeAttempts } from './attempts';
import { budgetFeedback, canCompactAfterFailure } from './budgetFeedback';
import { finishChildThread } from './childThread';
import { enqueue } from './delivery';
import { finishExternal } from './external/terminal';
import { persistHistory } from './history';
import { hasServerHook } from './hostHooks';
import { retireLease } from './leaseTransfer';
import { forgetPlan } from './planProjection';
import { retireSnapshots } from './snapshotRegistry';
import { conflict, invalid, type LockedTurn, type LoopState, sha256 } from './state';
import { scheduleNextFollowUp } from './successor';
import { policyNotice } from './terminalHistory';
import { assertStillAuthorized, readPlan } from './transaction';

function failureMessage(state: LoopState, reason: string, context?: LoopContext) {
  if (state.external) return 'External agent execution failed.';
  const explanation = policyNotice(reason);
  if (explanation) return explanation;
  switch (reason) {
    case 'interrupted': {
      return 'Model execution was interrupted.';
    }
    case 'budget': {
      return 'The agent reached its execution budget.';
    }
    case 'deadline': {
      return 'The agent reached its execution deadline.';
    }
    case 'plan_changed': {
      return 'The execution settings changed during a model request.';
    }
    case 'action_rejected': {
      return 'The requested tool action is no longer authorized.';
    }
    case 'dependency_failed': {
      return 'A required tool action did not complete successfully.';
    }
    case 'invalid_tool': {
      return 'The model returned a tool request that could not be validated.';
    }
    case 'invalid_context': {
      return 'The agent could not prepare the model input.';
    }
    case 'context_budget': {
      return budgetFeedback(state.agentShare ? undefined : context?.blocked);
    }
    case 'required_material': {
      return 'A required attachment or instruction is unavailable. Check access or choose a compatible model.';
    }
    default: {
      return 'Model request failed.';
    }
  }
}

// Caller holds the operation lock. Losing permission anywhere between
// Acquire and the final write must not expose the uncommitted output, accept
// a transfer receipt or leave a live lease waiting for another owner.
export async function closeIfRevoked(turn: LockedTurn) {
  try {
    await assertStillAuthorized(turn);
    return false;
  } catch (error) {
    if (
      !turn.state.branchId ||
      !(error instanceof ConnectError) ||
      error.code !== Code.PermissionDenied
    )
      throw error;
  }
  turn.state = { ...turn.state, accessRevoked: true, stopRequested: true };
  const result = create(ModelResultSchema, { finishReason: 'stopped' });
  await writeOutcome(turn, result, {
    commitId: 'access-revoked',
    commitDigest: sha256(toBinary(ModelResultSchema, result)),
  });
  return true;
}

// This is a producer assertion covered by the Commit digest, never inferred
// from an operation's success or the largest step currently in the archive.
// Unknown, absent and inconsistent assertions leave the independent Seal
// path intact. A diagnostic fault must not invalidate a business result.
function captureSeal(state: LoopState, result: ModelResult): LoopState['traceSealStatus'] {
  if (
    !result.traceSealStatus ||
    state.tracePolicy !== 'full' ||
    state.leaseTransfer?.acknowledged === 'missing' ||
    state.accessRevoked ||
    result.traceSeq === 0n ||
    result.traceSeq < BigInt(state.traceSeq)
  )
    return;
  const expected = ['interrupted', 'stopped'].includes(result.finishReason)
    ? 'interrupted'
    : result.errorMessage
      ? 'error'
      : 'done';
  return result.traceSealStatus === expected ? expected : undefined;
}

export async function writeOutcome(
  turn: LockedTurn,
  result: ModelResult,
  receipt: { commitDigest: string; commitId: string },
) {
  const { db, row, state } = turn;
  const evidence = state.branchId ? await summarizeAttempts(turn) : undefined;
  const failed = !!result.errorMessage || ['error', 'interrupted'].includes(result.finishReason);
  const stopped = !!state.stopRequested || ['stopped', 'cancelled'].includes(result.finishReason);
  const status = stopped ? 'interrupted' : failed ? 'error' : 'done';
  const external = state.external
    ? await finishExternal(turn, result, status === 'done')
    : undefined;
  const usage = external?.usage ?? (evidence ? evidence.usage : parseUsage(result.usage));
  let context: LoopContext | undefined;
  let contextJson: string | undefined;
  if (result.contextJson) {
    if (result.contextJson.length > 64 * 1024) invalid();
    try {
      context = loopContextSchema.parse(JSON.parse(result.contextJson));
      contextJson = JSON.stringify(context);
    } catch {
      invalid();
    }
  }
  const error =
    failed && !stopped
      ? {
          message: failureMessage(state, result.finishReason, context),
          ...(canCompactAfterFailure(state, result.finishReason, context?.blocked)
            ? {
                type: AgentRuntimeErrorType.ExceededContextWindow,
                body: { code: 'context_budget' },
              }
            : { type: 'ServerAgentRuntimeError' }),
        }
      : null;
  const now = new Date();
  if (result.traceSeq > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
  const finished: LoopState = {
    ...state,
    ...receipt,
    attemptId: result.attemptId || state.attemptId,
    contextJson,
    finishReason: stopped ? 'stopped' : result.finishReason,
    historyRev: state.historyRev + 1,
    leaseUntilMs: undefined,
    needsReconciliation:
      evidence?.needsReconciliation ??
      ((result.finishReason === 'interrupted' || (stopped && !usage)) &&
        state.phase === 'dispatched'),
    phase: 'committed',
    parkId: undefined,
    parkDeadlineMs: undefined,
    sealedSeq: state.acceptedSeq,
    systemRole: undefined,
    traceSealStatus: captureSeal(state, result),
    traceSeq: Math.max(state.traceSeq, Number(result.traceSeq)),
  };
  const plan =
    !state.accessRevoked && state.branchId && row.topicId ? await readPlan(turn) : undefined;
  if (state.branchId && row.topicId) {
    if (state.parkId) {
      await releaseWait(db, row.id, true);
      await retireDrafts(db, row.id);
    }
    const pending = and(
      eq(toolRequests.ownerTurn, row.id),
      inArray(toolRequests.status, ['pending', 'approved', 'claimed']),
    );
    if (stopped || failed) {
      await expireTools(db, row.id);
    }
    const [count] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(toolRequests)
      .where(pending);
    finished.pendingCount = count.n;
  }
  if (row.topicId) {
    finished.billingReason =
      status === 'done' &&
      ['max_steps', 'cost_limit', 'tool_call_repeat_limit', 'waiting_for_human'].includes(
        result.finishReason,
      )
        ? result.finishReason
        : status === 'done' && finished.pendingCount > 0 && !result.outputText
          ? 'waiting_for_human'
          : status;
    finished.tailMessageId =
      external?.tailId ?? (await persistHistory(turn, result, plan, evidence, error));
    if (state.branchId) {
      // A revoked owner may still release its own slot. Never publish a
      // result or touch a successor's branch after an ownership change.
      const head = await branchHead(db, row, row.topicId, row.threadId, true);
      if (
        head &&
        head.id === state.branchId &&
        head.activeTurnId === row.id &&
        head.historyRev === state.historyRev
      ) {
        if (
          !(await writeBranch(db, row, row.topicId, row.threadId, head, {
            ...head,
            activeTurnId: null,
            generation: state.generation,
            historyRev: finished.historyRev,
            tailMessageId: state.accessRevoked
              ? head.tailMessageId
              : (finished.tailMessageId ?? null),
          }))
        )
          conflict(state, 'HISTORY_CHANGED');
      } else if (!state.accessRevoked) conflict(state, 'HISTORY_CHANGED');
    }
    if (state.child)
      await finishChildThread(turn, status, now, plan?.route?.model ?? row.model, {
        totalLlmCalls: evidence?.attempts.size ?? result.runs.length,
        totalTokens: usage?.totalTokens ?? 0,
        totalToolCalls: result.runs.reduce(
          (n, run) => n + (run.response?.toolCalls.length ?? 0),
          0,
        ),
        totalCost: usage?.cost ?? 0,
      });
    else if (!row.threadId)
      await new TopicModel(
        db,
        row.userId,
        row.workspaceId ?? undefined,
        undefined,
        state.agentShare || row.appContext?.channelBinding
          ? { includeShareVisitor: true }
          : undefined,
      ).settleRunningOperation(row.topicId, row.id, stopped ? 'active' : 'unread');
  }
  await db
    .with(retireLease(turn))
    .update(agentOperations)
    .set({
      completedAt: now,
      completionReason: status,
      error,
      llmCalls:
        external?.llmCalls ?? evidence?.attempts.size ?? (state.phase === 'dispatched' ? 1 : 0),
      metadata: sql`jsonb_set(coalesce(${agentOperations.metadata},'{}'::jsonb),'{loop}',${JSON.stringify(finished)}::jsonb)`,
      model: plan?.route?.model ?? row.model,
      provider: plan?.route?.provider ?? row.provider,
      processingTimeMs: Math.min(
        2147483647,
        Math.max(0, now.getTime() - (row.startedAt ?? row.createdAt).getTime()),
      ),
      status,
      stepCount:
        external?.stepCount ??
        (state.branchId ? result.runs.length : state.phase === 'dispatched' ? 1 : 0),
      toolCalls:
        external?.toolCalls ??
        result.runs.reduce((n, run) => n + (run.response?.toolCalls.length ?? 0), 0),
      totalCost: usage?.cost,
      totalInputTokens: usage?.totalInputTokens,
      totalOutputTokens: usage?.totalOutputTokens,
      totalTokens: usage?.totalTokens,
      updatedAt: now,
      usage: usage && { ...usage },
    })
    .where(eq(agentOperations.id, row.id));
  if (state.branchId) {
    if (!state.accessRevoked) await scheduleNextFollowUp({ ...turn, state: finished });
    await enqueue(db, row.id, finished, 'final');
  }
  if (!state.branchId && stopped)
    await db
      .update(agentLoopOutbox)
      .set({ ackAt: now })
      .where(and(eq(agentLoopOutbox.turnId, row.id), eq(agentLoopOutbox.kind, 'stop')));
  if (state.branchId)
    await freezeSettlement(
      db,
      row.id,
      finished.billingReason ?? status,
      Math.max(
        0,
        Math.min(2147483647, now.getTime() - (row.startedAt ?? row.createdAt).getTime()) -
          (finished.waitDurationMs ?? 0),
      ),
    );
  await enqueue(db, row.id, finished, 'settle');
  if (finished.agentSignals && !finished.agentShare && !finished.accessRevoked)
    await enqueue(db, row.id, finished, 'signal');
  if (finished.legacyQueue && !finished.accessRevoked)
    await enqueue(db, row.id, finished, 'legacy-queue');
  if (state.child) await enqueue(db, row.id, finished, 'child-complete');
  if (state.branchId && (failed || stopped)) await enqueue(db, row.id, finished, 'cancel-children');
  if (state.hasHooks || state.webhookWake?.channel || hasServerHook('onComplete'))
    await enqueue(db, row.id, finished, 'hook');
  forgetPlan(turn);
  if (state.checkpointStoreId) await retireSnapshots(db, row.id, state.deploymentId);
  turn.state = finished;
  return finished;
}
