import type { MessageInitShape } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import pMap from 'p-map';

import {
  type AgentInterventionReviewStatus,
  onAgentInterventionResolutionPublished,
  type ResolveAgentInterventionResult,
  rollbackAgentInterventionResolution,
} from '@/business/server/agent-run/agentInterventionReview';
import { HumanApprovalAlreadyResolvedError, MessageModel } from '@/database/models/message';
import { agentOperations } from '@/database/schemas';
import type { Approval } from '@/server/modules/AgentLoop/proto/input_pb';
import { type DecisionSchema, SignalStatus } from '@/server/modules/AgentLoop/proto/signal_pb';

import { StopPendingApprovalRejectedError } from '../../aiAgent/intervention/errors';
import { settleStoppedBatch } from '../../aiAgent/intervention/stoppedBatch';
import { closeReviews } from '../host/approvals';
import { type HostOperation, isEnded } from '../host/operation';
import { controlResult } from '../host/resultControl';
import type { SignalInit, TurnServices } from './services';
import { stopTurn } from './stop';

type ClaimedResolution = Extract<ResolveAgentInterventionResult, { state: 'claimed' }>;
type DecisionInit = MessageInitShape<typeof DecisionSchema>;

export type DecisionServices = Pick<TurnServices, 'db' | 'report' | 'signal'>;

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
    return stopTurn(services, operation.id, {
      actorId,
      signalId: `decision:${resolutionId}:stop`,
    });
  }
  const decisions = await decisionsOf(model, request);
  for (const decision of decisions)
    await send(decision.toolMessageId!, {
      case: 'decision',
      value: { ...decision, approval, batchSize: decisions.length, resolutionId },
    });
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
  approval?: Approval,
) {
  const { claimId, ownerUserId, resolutionRequestId, runtimeAction: action } = resolution;
  if (action.type === 'heterogeneous_response')
    throw new Error('An external agent does not run on the Go engine');
  const workspaceId = resolution.workspaceId ?? operation.workspaceId ?? undefined;
  const claim = { actorUserId: actorId, claimId, ownerUserId, resolutionRequestId, workspaceId };
  try {
    await sendDecisions(services, {
      action,
      actorId,
      approval,
      operation,
      resolutionId: resolutionRequestId,
    });
  } catch (error) {
    if (
      error instanceof HumanApprovalAlreadyResolvedError ||
      error instanceof StopPendingApprovalRejectedError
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
