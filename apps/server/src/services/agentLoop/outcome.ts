import { create, toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  AgentRuntimeErrorType,
  type ChatMessageError,
  type LoopContext,
  loopContextSchema,
} from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';

import { sanitizeVisitorError } from '@/database/models/message';
import { recomputeTopicUsage } from '@/database/models/topicUsage';
import { type AgentOperationError, agentOperations, topics } from '@/database/schemas';
import type { Transaction } from '@/database/type';
import { branchHead, writeBranch } from '@/database/utils/loopBranch';
import { type ModelResult, ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { freezeSettlement } from './admission';
import { readOutput } from './attemptOutput';
import { parseUsage, summarizeAttempts } from './attempts';
import { budgetFeedback, canCompactAfterFailure } from './budgetFeedback';
import { channelDeviceDigest } from './channelDevices';
import { finishChildThread } from './childThread';
import { cancelDeadline } from './deadlines';
import { enqueue } from './delivery';
import { expireTools, listTurnTools } from './execution/toolRequests';
import { releaseWait } from './execution/waits';
import { finishExternal } from './external/terminal';
import { persistHistory } from './history';
import { ownUsage, rollup } from './operationUsage';
import { closedByHost, conflict, invalid, type LockedTurn, type LoopState, sha256 } from './state';
import { policyNotice } from './terminalHistory';
import { closeToolCard } from './toolCard';
import { terminalSnapshot } from './traceDestination';
import {
  assertSourceMessage,
  assertStillAuthorized,
  businessMetadata,
  readPlan,
  requireBranch,
  writeState,
} from './transaction';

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

const publicErrorBytes = 16 * 1024;

/** The error the worker announces with the end of the turn. The full record
 * stays in the database, where every reader applies its own access rules. */
function publicError(error: ChatMessageError | null, visitor: boolean) {
  if (!error) return;
  const visible = visitor ? sanitizeVisitorError(error) : error;
  if (JSON.stringify(visible).length <= publicErrorBytes) return visible;
  const { message, type } = visible!;
  return { message: message?.slice(0, 2048), type };
}

// Caller holds the operation lock. Losing permission anywhere between
// Acquire and the final write must not expose the uncommitted output, accept
// a transfer receipt or leave a live lease waiting for another owner.
export async function closeIfRevoked(turn: LockedTurn) {
  try {
    await assertStillAuthorized(turn);
    await assertSourceMessage(turn);
    return false;
  } catch (error) {
    if (
      !turn.state.branchId ||
      !(error instanceof ConnectError) ||
      error.code !== Code.PermissionDenied
    )
      throw error;
  }
  requireBranch(turn);
  turn.state = { ...turn.state, accessRevoked: true, stopRequested: true };
  const result = create(ModelResultSchema, { finishReason: 'stopped' });
  await writeOutcome(turn, result, {
    commitId: 'access-revoked',
    commitDigest: sha256(toBinary(ModelResultSchema, result)),
  });
  return true;
}

export async function writeOutcome(
  turn: LockedTurn,
  result: ModelResult,
  receipt: { commitDigest: string; commitId: string },
) {
  requireBranch(turn);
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
  const attempt = evidence?.attempts.get(result.attemptId);
  // What the provider answered, in the shape the previous engine stored it. The
  // reasons this engine ends a turn for have their own explanation.
  const providerError =
    failed && !stopped && result.finishReason === 'error' && attempt?.hasOutput
      ? (await readOutput(db, row.id, attempt.attemptId))?.error
      : undefined;
  const error: ChatMessageError | null =
    failed && !stopped
      ? (providerError ?? {
          message: failureMessage(state, result.finishReason, context),
          ...(canCompactAfterFailure(state, result.finishReason, context?.blocked)
            ? {
                type: AgentRuntimeErrorType.ExceededContextWindow,
                body: { code: 'context_budget' },
              }
            : { type: 'ServerAgentRuntimeError' }),
        })
      : null;
  const now = new Date();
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
    pending: true,
  };
  const plan =
    !state.accessRevoked && state.branchId && row.topicId ? await readPlan(turn) : undefined;
  await releaseWait(db, row.id, true);
  if (stopped || failed) {
    const closed = await expireTools(db, row.id);
    for (const action of closed) {
      await closeToolCard(turn, action);
      await cancelDeadline(turn, { kind: 'action', actionId: action.id });
    }
  }
  const tools = await listTurnTools(db, row.id);
  finished.channelDeviceDigest = channelDeviceDigest(turn, tools);
  finished.pendingCount = tools.filter((t) =>
    ['pending', 'approved', 'claimed'].includes(t.status),
  ).length;
  const own = ownUsage(turn, result, evidence, tools, usage, external);
  const totals = await rollup(db, row, own.usage, own.cost);
  const completionReason =
    status === 'done' &&
    (result.finishReason === 'cost_limit' ||
      result.finishReason === 'max_steps' ||
      result.finishReason === 'tool_call_repeat_limit')
      ? result.finishReason
      : status;
  const completedAt = now.getTime(),
    startedAt = (row.startedAt ?? row.createdAt).getTime();
  const model = plan?.route?.model ?? row.model,
    provider = plan?.route?.provider ?? row.provider;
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
      external?.tailId ??
      (await persistHistory(turn, result, plan, evidence, error, tools.length > 0));
  }
  finished.summaryJson = JSON.stringify({
    agentId: row.agentId,
    completedAt,
    completionReason,
    error: publicError(error, !!state.agentShare),
    model,
    operationId: row.id,
    provider,
    startedAt,
    topicId: row.topicId,
    totalCost: totals.totalCost,
    totalTokens: totals.totalTokens,
    traceId: row.id,
    userId: row.userId,
  });
  await db
    .update(agentOperations)
    .set({
      ...totals,
      completedAt: now,
      completionReason,
      error: error as AgentOperationError | null,
      model,
      provider,
      status,
      updatedAt: now,
      humanInterventions: own.usage.humanInteraction.approvalRequests,
      humanWaitingTimeMs: Math.min(2147483647, own.usage.humanInteraction.totalWaitingTimeMs),
      interruption:
        stopped || result.finishReason === 'interrupted'
          ? {
              canResume: false,
              interruptedAt: now.toISOString(),
              reason: finished.finishReason || status,
            }
          : null,
      metadata: businessMetadata(finished),
      traceS3Key: terminalSnapshot(row, row.id, finished),
      processingTimeMs: Math.min(2147483647, Math.max(0, completedAt - startedAt)),
      stepCount: own.stepCount,
      usage: { ...own.usage },
      cost: { ...own.cost },
    })
    .where(eq(agentOperations.id, row.id));

  if (row.topicId && !state.branchId && !row.threadId) {
    const { TopicModel } = await import('@/database/models/topic');
    await new TopicModel(db, row.userId, row.workspaceId ?? undefined).settleRunningOperation(
      row.topicId,
      row.id,
      stopped ? 'active' : 'unread',
    );
  }
  if (row.topicId && state.branchId) {
    const head = await branchHead(db, row, row.topicId, row.threadId, true);
    if (
      head &&
      head.id === state.branchId &&
      head.activeTurnId === row.id &&
      head.historyRev === state.historyRev
    ) {
      const next = {
        ...head,
        activeTurnId: null,
        generation: state.generation,
        historyRev: finished.historyRev,
        tailMessageId: state.accessRevoked ? head.tailMessageId : (finished.tailMessageId ?? null),
      };
      const ownMarker = sql`${topics.metadata}#>>'{runningOperation,operationId}'=${row.id}`;
      const settlement = row.threadId
        ? undefined
        : {
            metadata: sql`jsonb_set(case when ${ownMarker}
           then ${topics.metadata}||jsonb_build_object('lastSettledOperationId',${row.id}::text,'runningOperation',null)
           else ${topics.metadata} end,'{loopBranch}',${JSON.stringify(next)}::jsonb)`,
            status: sql`case when ${ownMarker} and ${topics.status} in ('running','waitingForHuman')
          then ${stopped ? 'active' : 'unread'}::text else ${topics.status} end`,
            updatedAt: now,
          };
      if (row.threadId && !(await writeBranch(db, row, row.topicId, row.threadId, head, next)))
        conflict(state, 'HISTORY_CHANGED');
      await recomputeTopicUsage(
        db as unknown as Transaction,
        row.userId,
        row.topicId,
        row.workspaceId ?? undefined,
        settlement,
      );
    } else if (!state.accessRevoked) conflict(state, 'HISTORY_CHANGED');
    if (state.child)
      await finishChildThread(turn, status, now, model, {
        totalLlmCalls: totals.llmCalls,
        totalTokens: totals.totalTokens,
        totalToolCalls: totals.toolCalls,
        totalCost: totals.totalCost,
      });
    if (!state.accessRevoked && (status === 'done' || state.external))
      await enqueue(db, row.id, finished, 'followUp');
    await enqueue(db, row.id, finished, 'final');
  }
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
  if (closedByHost(finished)) await enqueue(db, row.id, finished, 'retire');
  if (finished.agentSignals && !finished.agentShare && !finished.accessRevoked)
    await enqueue(db, row.id, finished, 'signal');
  if (state.child) await enqueue(db, row.id, finished, 'child-complete');
  if (state.branchId && (failed || stopped)) await enqueue(db, row.id, finished, 'cancel-children');
  // Callbacks are only one of its consumers: verification, recall, analysis and
  // file Works all start from the same event.
  if (row.topicId) await enqueue(db, row.id, finished, 'hook');
  await writeState(turn, finished);
  return finished;
}
