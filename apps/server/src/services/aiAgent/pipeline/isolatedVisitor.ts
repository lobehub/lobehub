import { ChannelIdentifier } from '@lobechat/const';
import { TRPCError } from '@trpc/server';

import type { AgentConfigWithId } from '@/server/services/agent';

import type { RunFacts } from '../runFacts';
import type { InternalExecAgentParams } from '../types';
import type { ExecAgentTurnDeps } from './execTurn';

/**
 * A restricted dispatch may only narrow an already-authorized visitor turn.
 * Never opt ordinary models into visitor topics or treat this as a share grant.
 */
export const narrowIsolatedVisitorRun = (
  { topicModel }: Pick<ExecAgentTurnDeps, 'topicModel'>,
  params: InternalExecAgentParams,
): InternalExecAgentParams => {
  const { appContext, exclusivePluginIds, isolatedVisitorUserId } = params;
  if (isolatedVisitorUserId === undefined) return params;
  if (
    !isolatedVisitorUserId.trim() ||
    !topicModel.includesShareVisitors ||
    !appContext?.topicId ||
    !params.agentConfigSnapshot ||
    params.shareGate ||
    exclusivePluginIds?.length !== 1 ||
    exclusivePluginIds[0] !== ChannelIdentifier ||
    params.fileIds?.length ||
    params.files?.length ||
    params.functionTools?.length ||
    params.existingMessageIds?.length ||
    params.deviceId ||
    params.localDeviceId ||
    params.requireDevice ||
    params.taskId ||
    params.evalRuntime ||
    params.evalContext ||
    params.mentionedAgents?.length ||
    params.resume ||
    params.resumeApproval ||
    params.resumeApprovals?.length ||
    params.resumeToolResult ||
    params.parentMessageId
  )
    throw new Error('Invalid isolated visitor dispatch');
  return { ...params, appContext: { topicId: appContext.topicId } };
};

/** The agent of an isolated turn: the dispatched snapshot, and nothing else of its owner. */
export const resolveIsolatedAgentConfig = async (
  deps: Pick<ExecAgentTurnDeps, 'agentModel' | 'topicModel' | 'workspaceId'>,
  { agentConfigSnapshot, agentId, appContext, isolatedVisitorUserId }: InternalExecAgentParams,
  identifier: string,
  runFacts: RunFacts,
): Promise<AgentConfigWithId> => {
  // Check before even resolving conversation mode: that can update a
  // legacy topic. The starting model and turn setup reuse this read.
  const topicId = appContext?.topicId;
  if (!topicId || !agentConfigSnapshot) throw new Error('Invalid isolated visitor dispatch');
  const topic = await runFacts.topic(topicId, () => deps.topicModel.findById(topicId));
  if (
    topic?.senderId !== isolatedVisitorUserId ||
    !topic?.agentId ||
    (agentId && topic.agentId !== agentId)
  )
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Topic not found' });

  // The scoped identity read checks live ownership without loading the
  // owner's defaults, assigned knowledge or enabled file contents.
  const identity = await deps.agentModel.getAgentVisibilityMeta(topic.agentId);
  if (!identity || (!agentId && identity.slug !== identifier))
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Agent not found' });
  return {
    ...agentConfigSnapshot,
    id: topic.agentId,
    slug: null,
    userId: identity.userId,
    visibility: identity.visibility,
    workspaceId: deps.workspaceId ?? null,
  };
};
