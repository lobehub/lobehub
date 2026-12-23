import type { ExecAgentResult } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { isRecord } from '@lobechat/utils/object';
import { TRPCError } from '@trpc/server';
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
import { branchHead } from '@/database/utils/loopBranch';
import {
  validateApprovalDecisions,
  validateToolResultResume,
} from '@/server/services/aiAgent/pipeline/approvalResume';
import { loadResumeParentMessage } from '@/server/services/aiAgent/pipeline/resumeParent';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import type { HostOperation } from '../host/operation';
import { approvalAfterReview, approvalFor } from './approval';
import { carryOutResolution, sendDecisions } from './decisions';
import { isTurn } from './identity';
import type { TurnServices } from './services';

type ClaimedResolution = Extract<ResolveAgentInterventionResult, { state: 'claimed' }>;
type Services = Pick<TurnServices, 'db' | 'signal' | 'store'>;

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
  { actorId, visitor }: { actorId: string; visitor: boolean },
) {
  const { ownerUserId, runtimeAction: action, workspaceId } = resolution;
  const operation = await readOperation(services, action.operationId, {
    userId: ownerUserId,
    workspaceId,
  });
  const goesOn = action.type === 'resume_approval' || action.type === 'resume_tool_result';
  const status = await carryOutResolution(
    services,
    operation,
    resolution,
    actorId,
    goesOn ? await approvalAfterReview(services, operation, visitor) : undefined,
  );
  return {
    execution: goesOn ? await continued(services, operation, action.parentMessageId) : undefined,
    status,
  };
}

type ResumeParams = Pick<
  InternalExecAgentParams,
  | 'appContext'
  | 'approvalResolutionRequestId'
  | 'approvalSourceOperationId'
  | 'parentMessageId'
  | 'resumeApproval'
  | 'resumeApprovals'
  | 'resumeToolResult'
  | 'shareGate'
  | 'userInterventionConfig'
>;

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
  params: ResumeParams,
): Promise<ExecAgentResult | undefined> {
  const { resumeApproval, resumeApprovals, resumeToolResult, shareGate } = params;
  const approvalDecisions = resumeApprovals?.length
    ? resumeApprovals
    : resumeApproval
      ? [resumeApproval]
      : [];
  const target = approvalDecisions[0] ?? resumeToolResult;
  if (!target) return;
  const asked = (await messageModel.findMessagePlugin(target.parentMessageId))?.intervention;
  if (!isTurn(params.approvalSourceOperationId ?? asked?.operationId)) return;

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
  await sendDecisions(turn, {
    action: resumeToolResult
      ? { ...resumeToolResult, type: 'resume_tool_result' }
      : { decisions: approvalDecisions, type: 'resume_approval' },
    actorId: shareGate?.visitorUserId ?? userId,
    approval: await approvalFor(
      turn,
      operation.id,
      params.userInterventionConfig ?? { approvalMode: shareGate ? 'manual' : 'headless' },
    ),
    operation,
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

const visitorOf = ({ metadata }: HostOperation) => {
  const loop = metadata?.loop;
  const share = isRecord(loop) && isRecord(loop.agentShare) ? loop.agentShare : {};
  return { shareId: share.shareId, visitorUserId: share.visitorUserId };
};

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
  const notFound = () => new TRPCError({ code: 'NOT_FOUND', message: 'Operation not found' });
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
    throw notFound();
  const { agentId, userId: ownerUserId, workspaceId } = operation;
  const resolution = await resolveAgentInterventionBySource({
    ...source,
    actorUserId: visitorUserId,
    operationId,
    shareVisitor: { agentId, ownerUserId, topicId },
    workspaceId: workspaceId ?? undefined,
  });
  if (!resolution.handled) throw notFound();
  if (resolution.state === 'already_resolved')
    return { state: resolution.state, status: resolution.status };
  const { status } = await dispatchTurnResolution(services, resolution, {
    actorId: visitorUserId,
    visitor: true,
  });
  return { state: 'claimed', status };
}
