import { create, type MessageInitShape } from '@bufbuild/protobuf';
import type { SerializedAgentHook } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import pMap from 'p-map';

import {
  type AgentInterventionRuntimeAction,
  onAgentInterventionResolutionPublished,
  type ResolveAgentInterventionResult,
  rollbackAgentInterventionResolution,
} from '@/business/server/agent-run/agentInterventionReview';
import { HumanApprovalAlreadyResolvedError, MessageModel } from '@/database/models/message';
import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { Approval } from '@/server/modules/AgentLoop/proto/input_pb';
import {
  type DecisionSchema,
  type SignalRequest,
  SignalRequestSchema,
  type SignalResponse,
  SignalStatus,
} from '@/server/modules/AgentLoop/proto/signal_pb';
import { closeOperationReviews } from '@/server/services/agentRuntime/abortOperationCards';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { controlDeferredToolResult } from '@/server/services/agentRuntime/hooks/deferredToolResultControl';

import { type HostOperation, isEnded } from './operation';
import { operationState } from './turnState';

type ClaimedResolution = Extract<ResolveAgentInterventionResult, { state: 'claimed' }>;
type RuntimeAction = Exclude<AgentInterventionRuntimeAction, { type: 'heterogeneous_response' }>;
type DecisionInit = MessageInitShape<typeof DecisionSchema>;

export interface DecisionServices {
  db: LobeChatDatabase;
  /** `TurnService.Signal`. */
  signal: (request: SignalRequest) => Promise<SignalResponse>;
}

export interface DecisionRequest {
  action: RuntimeAction;
  actorId: string;
  /** Settings for the later calls of the turn, as the previous continuation got them. */
  approval?: Approval;
  operation: HostOperation;
  /** The same ID always decides the same way. A repeated request changes nothing. */
  resolutionId: string;
}

const statusOf = (action: RuntimeAction) => {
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
  action: Extract<RuntimeAction, { type: 'resume_tool_result' }>,
): Promise<DecisionInit> {
  const skipped = action.outcome === 'skipped';
  const { result } = await controlDeferredToolResult(
    {
      dispatcher: hookDispatcher,
      loadDurableHooks: async () => operation.metadata?._hooks as SerializedAgentHook[] | undefined,
      loadState: async (id) => (id === operation.id ? operationState(operation) : null),
      messageModel: model,
      userId: operation.userId,
      workspaceId: operation.workspaceId ?? undefined,
    },
    {
      operationId: operation.id,
      result: { content: action.content, state: action.pluginState, success: !skipped },
      toolMessageId: action.parentMessageId,
    },
  );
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
  return pMap(
    action.decisions,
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
export async function sendDecisions({ db, signal }: DecisionServices, request: DecisionRequest) {
  const { action, actorId, approval, operation, resolutionId } = request;
  const workspaceId = operation.workspaceId ?? undefined;
  const model = new MessageModel(db, operation.userId, workspaceId, undefined, {
    includeShareVisitor: true,
  });
  const send = async (id: string, kind: MessageInitShape<typeof SignalRequestSchema>['kind']) => {
    const { status } = await signal(
      create(SignalRequestSchema, {
        actorId,
        kind,
        sentAtMs: BigInt(Date.now()),
        signalId: `decision:${resolutionId}:${id}`,
        turnId: operation.id,
      }),
    );
    if (status === SignalStatus.ACCEPTED || status === SignalStatus.DUPLICATE) return;
    if (status === SignalStatus.TURN_ENDED && action.type === 'stop') return;
    if (status === SignalStatus.TURN_ENDED || status === SignalStatus.CONFLICT)
      throw new HumanApprovalAlreadyResolvedError(id);
    throw new Error(`The turn did not take the decision: ${status}`);
  };

  if (action.type === 'stop')
    return send('stop', { case: 'stop', value: { reason: 'user_stopped' } });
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
    if (error instanceof HumanApprovalAlreadyResolvedError) {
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

/** Ends the records a finished turn left open. Go has settled the cards. */
export const closeReviews = (db: LobeChatDatabase, { id, userId, workspaceId }: HostOperation) =>
  closeOperationReviews(db, { operationId: id, userId, workspaceId: workspaceId ?? undefined });
