import type { NewAgentOperation } from '../schemas/agentOperations';
import type { RecordOperationStartParams } from './agentOperation';

export function operationStart(
  params: RecordOperationStartParams,
  userId: string,
  workspaceId?: string,
): NewAgentOperation {
  return {
    agentId: params.agentId ?? null,
    appContext: params.appContext,
    chatGroupId: params.chatGroupId ?? null,
    id: params.operationId,
    maxSteps: params.maxSteps,
    ...(params.metadata ? { metadata: params.metadata } : {}),
    model: params.model,
    modelRuntimeConfig: params.modelRuntimeConfig,
    parentOperationId: params.parentOperationId ?? null,
    provider: params.provider,
    startedAt: params.startedAt ?? new Date(),
    status: 'running',
    taskId: params.taskId ?? null,
    threadId: params.threadId ?? null,
    topicId: params.topicId ?? null,
    trigger: params.trigger,
    userId,
    workspaceId: workspaceId ?? null,
  };
}
