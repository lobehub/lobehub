import { type ExecAgentResult, RequestTrigger } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { eq } from 'drizzle-orm';

import {
  type AgentInterventionReviewStatus,
  type AgentInterventionSourceAction,
  type AgentInterventionSourceTarget,
  resolveAgentInterventionBySource,
  type ResolveAgentInterventionResult,
} from '@/business/server/agent-run/agentInterventionReview';
import { MessageModel } from '@/database/models/message';
import { agentOperations } from '@/database/schemas';
import { branchHead } from '@/database/utils/turnBranch';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import {
  validateApprovalDecisions,
  validateToolResultResume,
} from '@/server/services/aiAgent/pipeline/approvalResume';
import { loadResumeParentMessage } from '@/server/services/aiAgent/pipeline/resumeParent';

import type { HostOperation } from '../host/operation';
import type { RenewalParams } from '../start/renew';
import { turnNotFound, visitorOf } from './access';
import { approvalAfterReview, approvalFor, interventionConfigOf } from './approval';
import { carryOutResolution, sendDecisions } from './decisions';
import { isTurn } from './identity';
import type { TurnServices } from './services';

type ClaimedResolution = Extract<ResolveAgentInterventionResult, { state: 'claimed' }>;
type Services = Pick<TurnServices, 'db' | 'renew' | 'report' | 'signal' | 'store'>;

async function readOperation(
  { db }: Services,
  id: string,
  owner: { userId: string; workspaceId?: string | null },
): Promise<HostOperation> {
  const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, id));
  if (!row || row.userId !== owner.userId || row.workspaceId !== (owner.workspaceId ?? null))
    throw new Error('Approval targets do not match the authoritative parked operation');
  return row;
}

/**
 * What a client gets for a decision. The previous engine started another run for
 * it. Here the same turn goes on, so the client goes on watching that one.
 */
async function continued(
  { db }: Services,
  operation: HostOperation,
  toolMessageId: string,
): Promise<ExecAgentResult> {
  const { agentId, createdAt, id, metadata, threadId, topicId, userId, workspaceId } = operation;
  const model = new MessageModel(db, userId, workspaceId ?? undefined, undefined, {
    includeShareVisitor: true,
  });
  const [branch, tool] = await Promise.all([
    branchHead(db, operation, topicId!, threadId),
    model.findById(toolMessageId),
  ]);
  return {
    agentId: agentId!,
    assistantMessageId: tool?.parentId ?? '',
    autoStarted: true,
    createdAt: createdAt.toISOString(),
    engine: 'go-v1',
    generation: branch?.generation,
    heteroType: null,
    historyRev: branch?.historyRev,
    message: 'Operation accepted',
    operationId: id,
    status: 'created',
    success: true,
    timestamp: new Date().toISOString(),
    topicId: topicId!,
    turnId: id,
    userMessageId: toolMessageId,
    ...(!!metadata?.groupMemberBridge &&
      operation.parentOperationId && {
        groupMemberContinuation: true,
        supervisorOperationId: operation.parentOperationId,
      }),
  };
}

/** A decision that was claimed in the review ledger, by the owner or by a visitor. */
export async function dispatchTurnResolution(
  services: Services,
  resolution: ClaimedResolution,
  {
    accepts,
    actorId,
    visitor,
  }: {
    /** What the client that decided can show, when it goes on watching. */
    accepts?: Pick<
      RenewalParams,
      'acceptsArtboardWorks' | 'acceptsFileWorks' | 'acceptsImageToolErrorCard'
    >;
    actorId: string;
    visitor: boolean;
  },
) {
  const { ownerUserId, runtimeAction: action, workspaceId } = resolution;
  const operation = await readOperation(services, action.operationId, {
    userId: ownerUserId,
    workspaceId,
  });
  const goesOn = action.type === 'resume_approval' || action.type === 'resume_tool_result';
  const approval = goesOn ? await approvalAfterReview(services, operation, visitor) : undefined;
  const status = await carryOutResolution(services, operation, resolution, actorId, {
    approval,
    renewal: goesOn
      ? {
          ...accepts,
          appContext: action.appContext as RenewalParams['appContext'],
          parentMessageId: action.parentMessageId,
          trigger: visitor ? RequestTrigger.AgentShare : RequestTrigger.Chat,
          userInterventionConfig: approval && interventionConfigOf(approval),
        }
      : undefined,
  });
  return {
    execution: goesOn ? await continued(services, operation, action.parentMessageId) : undefined,
    status,
  };
}

/**
 * A decision sent as another run of the agent, which is how clients without the
 * review ledger do it. Undefined when no turn of this engine asked. The checks
 * are the ones of the previous engine, up to where it writes the decision.
 */
export async function decideByRun(
  {
    messageModel,
    services,
    userId,
    workspaceId,
  }: {
    messageModel: MessageModel;
    services: () => Services;
    userId: string;
    workspaceId?: string;
  },
  params: RenewalParams,
): Promise<ExecAgentResult | undefined> {
  // Without the Go engine the previous one takes every answer.
  if (!readGoAgentRuntimeDeployment()) return;
  const { resumeApproval, resumeApprovals, resumeToolResult, shareGate } = params;
  // Any other number of answers is refused by the run.
  if ([resumeApproval, resumeApprovals, resumeToolResult].filter(Boolean).length !== 1) return;
  const approvalDecisions = resumeApprovals?.length
    ? resumeApprovals
    : resumeApproval
      ? [resumeApproval]
      : [];
  const target = approvalDecisions[0] ?? resumeToolResult;
  if (!target) return;
  // Every answer comes by here, so read only what may name a turn.
  if (params.approvalSourceOperationId) {
    if (!isTurn(params.approvalSourceOperationId)) return;
  } else {
    const plugin = await messageModel.findMessagePlugin(target.parentMessageId);
    if (!isTurn(plugin?.intervention?.operationId)) return;
  }

  const input = {
    appContext: params.appContext,
    approvalDecisions,
    parentMessageId: params.parentMessageId,
    providedApprovalResolutionRequestId: params.approvalResolutionRequestId,
    providedApprovalSourceOperationId: params.approvalSourceOperationId,
    resumeParentMessage: await loadResumeParentMessage({ messageModel }, params),
  };
  const { sourceOperationId } = resumeToolResult
    ? await validateToolResultResume(messageModel, { ...input, resumeToolResult })
    : await validateApprovalDecisions(messageModel, input);
  const turn = services();
  const operation = await readOperation(turn, sourceOperationId!, { userId, workspaceId });
  const userInterventionConfig = params.userInterventionConfig ?? {
    approvalMode: shareGate ? ('manual' as const) : ('headless' as const),
  };
  await sendDecisions(turn, {
    action: resumeToolResult
      ? { ...resumeToolResult, type: 'resume_tool_result' }
      : {
          decisions: approvalDecisions,
          parentMessageId: params.parentMessageId,
          type: 'resume_approval',
        },
    actorId: shareGate?.visitorUserId ?? userId,
    approval: await approvalFor(turn, operation.id, userInterventionConfig),
    operation,
    renewal: { ...params, userInterventionConfig },
    resolutionId: params.approvalResolutionRequestId ?? `legacy_${nanoid()}`,
  });
  return continued(turn, operation, target.parentMessageId);
}

export interface VisitorDecisionParams {
  action: AgentInterventionSourceAction;
  batchId: string;
  operationId: string;
  /** Repeating a request with the same id never decides twice. */
  resolutionRequestId: string;
  shareId: string;
  targets: AgentInterventionSourceTarget[];
  topicId: string;
  visitorUserId: string;
}

/**
 * A visitor answers the calls of their own turn, and reaches no other turn of
 * the creator. The caller has read the share, which must still be open.
 */
export async function decideForVisitor(
  services: Services,
  { operationId, shareId, topicId, visitorUserId, ...source }: VisitorDecisionParams,
): Promise<{
  state: 'already_resolved' | 'claimed';
  status: Exclude<AgentInterventionReviewStatus, 'pending' | 'unavailable'>;
}> {
  const [operation] = await services.db
    .select()
    .from(agentOperations)
    .where(eq(agentOperations.id, operationId));
  const visitor = operation && visitorOf(operation);
  if (
    !operation?.agentId ||
    operation.topicId !== topicId ||
    visitor?.shareId !== shareId ||
    visitor.visitorUserId !== visitorUserId
  )
    throw turnNotFound();
  const { agentId, userId: ownerUserId, workspaceId } = operation;
  const resolution = await resolveAgentInterventionBySource({
    ...source,
    actorUserId: visitorUserId,
    operationId,
    shareVisitor: { agentId, ownerUserId, topicId },
    workspaceId: workspaceId ?? undefined,
  });
  if (!resolution.handled) throw turnNotFound();
  if (resolution.state === 'already_resolved')
    return { state: resolution.state, status: resolution.status };
  const { status } = await dispatchTurnResolution(services, resolution, {
    actorId: visitorUserId,
    visitor: true,
  });
  return { state: 'claimed', status };
}
