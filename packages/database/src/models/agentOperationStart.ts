import type { NewAgentOperation } from '../schemas/agentOperations';
import { sourceBinding } from '../utils/operationSource';
import type { RecordOperationStartParams } from './agentOperation';

export const isReservedKey = (key: string) =>
  ['loop', 'loopTrace', 'loopBrowserTiming'].includes(key);

export function operationStart(
  params: RecordOperationStartParams,
  userId: string,
  workspaceId?: string,
): NewAgentOperation {
  if (params.metadata && Object.keys(params.metadata).some(isReservedKey))
    throw new Error('Operation metadata is server-owned');
  return {
    agentId: params.agentId ?? null,
    appContext: {
      ...params.appContext,
      sourceBinding: sourceBinding({
        ...params,
        userId,
        workspaceId,
      }),
    },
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
