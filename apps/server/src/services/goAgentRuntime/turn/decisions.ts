import type { MessageInitShape } from '@bufbuild/protobuf';
import type { Approval } from '@lobechat/proto/agent-runtime/input';
import { type DecisionSchema, SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import { and, eq, inArray } from 'drizzle-orm';
import pMap from 'p-map';

import {
  type AgentInterventionReviewStatus,
  onAgentInterventionResolutionPublished,
  type ResolveAgentInterventionResult,
  rollbackAgentInterventionResolution,
} from '@/business/server/agent-run/agentInterventionReview';
import { HumanApprovalAlreadyResolvedError, MessageModel } from '@/database/models/message';
import { agentOperations, messagePlugins } from '@/database/schemas';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { StopPendingApprovalRejectedError } from '../../aiAgent/intervention/errors';
import { settleStoppedBatch } from '../../aiAgent/intervention/stoppedBatch';
import { closeReviews } from '../host/approvals';
import { type HostOperation, isEnded, noteTrigger } from '../host/operation';
import { controlResult } from '../host/resultControl';
import type { RenewalParams } from '../start/renew';
import type { SignalInit, TurnServices } from './services';
import { stopOrEnd } from './stop';

type ClaimedResolution = Extract<ResolveAgentInterventionResult, { state: 'claimed' }>;
type DecisionInit = MessageInitShape<typeof DecisionSchema>;

export type DecisionServices = Pick<TurnServices, 'db' | 'renew' | 'report' | 'signal'>;

type SettledStatus = Exclude<AgentInterventionReviewStatus, 'pending' | 'unavailable'>;

/** What the turn has to know of a claimed action. */
export type DecidedAction =
  | {
      decisions: {
        /** The model hears about either kind of rejection. */
        decision: 'approved' | 'rejected' | 'rejected_continue';
        parentMessageId: string;
        rejectionReason?: string;
      }[];
      /** The card the request came from. */
      parentMessageId?: string;
      type: 'resume_approval';
    }
  | {
      content: string;
      outcome?: 'skipped' | 'submitted';
      parentMessageId: string;
      pluginState?: Record<string, unknown>;
      rejectionReason?: string;
      type: 'resume_tool_result';
    }
  | {
      batchId: string;
      terminalStatus: 'cancelled' | 'stopped';
      toolMessageIds: string[];
      topicId: string;
      type: 'stop';
    };

export interface DecisionRequest {
  action: DecidedAction;
  actorId: string;
  /** Settings for the later calls of the turn, as the previous continuation got them. */
  approval?: Approval;
  operation: HostOperation;
  /** The run the previous engine would start for it. Only a stop starts none. */
  renewal?: RenewalParams;
  /** The same ID always decides the same way. A repeated request changes nothing. Only a stop may lack one. */
  resolutionId?: string;
}

const statusOf = (action: DecidedAction): SettledStatus => {
  switch (action.type) {
    case 'resume_approval': {
      const kinds = new Set(action.decisions.map(({ decision }) => decision));
      return kinds.size > 1 ? 'mixed' : kinds.has('approved') ? 'approved' : 'rejected';
    }
    case 'resume_tool_result': {
      return action.outcome === 'skipped' ? 'skipped' : 'resolved';
    }
    case 'stop': {
      return action.terminalStatus;
    }
  }
};

/** An answer is the result of its call, so the hook that may withhold results sees it. */
async function answerOf(
  model: MessageModel,
  operation: HostOperation,
  action: Extract<DecidedAction, { type: 'resume_tool_result' }>,
): Promise<DecisionInit> {
  const skipped = action.outcome === 'skipped';
  const { result } = await controlResult(model, operation, {
    operationId: operation.id,
    result: { content: action.content, state: action.pluginState, success: !skipped },
    toolMessageId: action.parentMessageId,
  });
  return {
    answer: {
      content: result.content,
      errorJson: result.error == null ? '' : JSON.stringify(result.error),
      stateJson: result.state ? JSON.stringify(result.state) : '',
    },
    kind: skipped ? 'skip' : 'answer',
    reason: action.rejectionReason ?? '',
    toolMessageId: action.parentMessageId,
  };
}

async function decisionsOf(
  model: MessageModel,
  { action, operation }: DecisionRequest,
): Promise<DecisionInit[]> {
  if (action.type === 'stop') return [];
  if (action.type === 'resume_tool_result') return [await answerOf(model, operation, action)];
  // The answer to refusals hangs on the card the request came from, which Go
  // takes from the first decision.
  const isAnchor = (target: { parentMessageId: string }) =>
    target.parentMessageId === action.parentMessageId;
  return pMap(
    action.decisions.toSorted((a, b) => Number(isAnchor(b)) - Number(isAnchor(a))),
    async ({ decision, parentMessageId, rejectionReason }) => {
      const approved = decision === 'approved';
      return {
        // The claim stored the corrected arguments on the row.
        argumentsJson: approved
          ? (await model.findMessagePlugin(parentMessageId))?.arguments
          : undefined,
        kind: approved ? 'approve' : 'reject_continue',
        reason: rejectionReason ?? '',
        toolMessageId: parentMessageId,
      };
    },
    { concurrency: 5 },
  );
}

/**
 * Tells the turn what the user decided. Go stores the decision and goes on with
 * the same turn. Throws `HumanApprovalAlreadyResolvedError` when another
 * decision came first or the turn has ended.
 */
export async function sendDecisions(services: DecisionServices, request: DecisionRequest) {
  const { db, signal } = services;
  const { action, actorId, approval, operation } = request;
  const resolutionId = request.resolutionId ?? operation.id;
  const workspaceId = operation.workspaceId ?? undefined;
  const model = new MessageModel(db, operation.userId, workspaceId, undefined, {
    includeShareVisitor: true,
  });
  const send = async (id: string, kind: SignalInit['kind']) => {
    const response = await signal({
      actorId,
      kind,
      signalId: `decision:${resolutionId}:${id}`,
      turnId: operation.id,
    });
    // Go forgets a turn some time after its end.
    const status = response?.status ?? SignalStatus.TURN_ENDED;
    if (status === SignalStatus.ACCEPTED || status === SignalStatus.DUPLICATE) return;
    if (status === SignalStatus.TURN_ENDED || status === SignalStatus.CONFLICT)
      throw new HumanApprovalAlreadyResolvedError(id);
    throw new Error(`The turn did not take the decision: ${status}`);
  };

  if (action.type === 'stop') {
    // Go keeps what is on a closed card, and closes the ones left open itself.
    await settleStoppedBatch(model, operation, {
      ...action,
      approvalResolutionRequestId: request.resolutionId,
    });
    return stopOrEnd(
      db,
      operation.id,
      { actorId, signalId: `decision:${resolutionId}:stop` },
      services,
    );
  }
  const decisions = await decisionsOf(model, request);
  const { renewal = {} } = request;
  const { keep, plan } = await services.renew(operation, renewal);
  // Before the turn goes on: its next request is charged by this.
  if (renewal.trigger) await noteTrigger(db, operation.id, renewal.trigger);
  for (const [index, decision] of decisions.entries())
    await send(decision.toolMessageId!, {
      case: 'decision',
      value: {
        ...decision,
        approval,
        batchSize: decisions.length,
        plan: index === 0 ? plan : undefined,
        resolutionId,
      },
    });
  // The turn goes on by now. Only a later look at it would start from old settings.
  await keep().catch((error) => {
    turnLog.error('The request of a turn was not renewed', {
      error,
      operationId: operation.id,
    });
  });
}

const cardsOf = (action: DecidedAction) =>
  action.type === 'resume_approval'
    ? action.decisions.map(({ parentMessageId }) => parentMessageId)
    : action.type === 'stop'
      ? action.toolMessageIds
      : [action.parentMessageId];

/** Whether every card is as it was before anybody decided. */
async function areOpen({ db }: DecisionServices, { userId }: HostOperation, action: DecidedAction) {
  const rows = await db
    .select({ intervention: messagePlugins.intervention })
    .from(messagePlugins)
    .where(and(eq(messagePlugins.userId, userId), inArray(messagePlugins.id, cardsOf(action))));
  return rows.every(({ intervention }) => intervention?.status === 'pending');
}

/**
 * Carries out a claimed review decision. The claim is only given back when the
 * turn surely did not take it. After any other failure the same request has to
 * be repeated, which the turn recognizes.
 */
export async function carryOutResolution(
  services: DecisionServices,
  operation: HostOperation,
  resolution: ClaimedResolution,
  actorId: string,
  next: Pick<DecisionRequest, 'approval' | 'renewal'> = {},
) {
  const { claimId, ownerUserId, resolutionRequestId, runtimeAction: action } = resolution;
  if (action.type === 'heterogeneous_response')
    throw new Error('An external agent does not run on the Go engine');
  const workspaceId = resolution.workspaceId ?? operation.workspaceId ?? undefined;
  const claim = { actorUserId: actorId, claimId, ownerUserId, resolutionRequestId, workspaceId };
  let isSent = false;
  const signal: DecisionServices['signal'] = (init) => {
    isSent = true;
    return services.signal(init);
  };
  try {
    await sendDecisions(
      { ...services, signal },
      {
        ...next,
        action,
        actorId,
        operation,
        resolutionId: resolutionRequestId,
      },
    );
  } catch (error) {
    if (
      error instanceof HumanApprovalAlreadyResolvedError ||
      error instanceof StopPendingApprovalRejectedError ||
      // An earlier try of the same request may have reached the turn.
      (!isSent && (await areOpen(services, operation, action)))
    ) {
      await rollbackAgentInterventionResolution(claim);
      // Too late for the `finished` event to close what is open again now.
      const [row] = await services.db
        .select({ status: agentOperations.status })
        .from(agentOperations)
        .where(eq(agentOperations.id, operation.id));
      if (row && isEnded(row)) await closeReviews(services.db, operation);
    }
    throw error;
  }
  const status = statusOf(action);
  await onAgentInterventionResolutionPublished({ ...claim, status });
  return status;
}
