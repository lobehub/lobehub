import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { AgentRuntimeErrorType, type ExecAgentResult } from '@lobechat/types';

import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { createLoopClient } from '@/services/agentLoop';
import type { ChatStore } from '@/store/chat/store';
import { beginLoopTiming, resumeLoopTiming } from '@/utils/loopBrowserTiming';

import type { ExecuteGatewayAgentParams } from './executeGatewayAgentParams';
import type { ConnectGatewayParams } from './gatewayConnection';
import { bindBrowserActions } from './loopBrowserActions';
import { LoopSubscription } from './loopSubscription';

export function measureLoopStart({
  browserSubmittedAt,
  context,
  precreatedResult,
}: ExecuteGatewayAgentParams) {
  if (browserSubmittedAt === undefined || context.agentShareId || precreatedResult) return;
  const workspaceId = getActiveWorkspaceId();
  const requestAt = performance.now();
  return ({ operationId, assistantMessageId, engine }: ExecAgentResult) => {
    if (engine !== 'go-v1') return;
    beginLoopTiming(operationId, assistantMessageId, browserSubmittedAt, requestAt, (timing) =>
      createLoopClient(workspaceId).timing(operationId, timing),
    );
  };
}

export const createLoopSession = (
  get: () => ChatStore,
  params: ConnectGatewayParams,
  emit: (event: AgentStreamEvent) => void,
  onParked: () => void,
) => {
  const { answered, executor, localOperationId, observer, operationId, topicId } = params;
  const context = localOperationId ? get().operations?.[localOperationId]?.context : undefined;
  const workspaceId = getActiveWorkspaceId();
  if (!observer) {
    resumeLoopTiming(operationId, (timing) =>
      createLoopClient(workspaceId).timing(operationId, timing),
    );
  }
  const loop = new LoopSubscription(
    operationId,
    topicId,
    emit,
    createLoopClient(workspaceId),
    context?.threadId,
    answered,
  );
  loop.onParked = onParked;
  // The previous engine says it with this error. The message has the details.
  loop.onClientWait = () =>
    emit({
      data: {
        body: { reason: 'no_executor' },
        errorType: AgentRuntimeErrorType.ClientLlmExecutorUnavailable,
      },
      operationId,
      stepIndex: 0,
      timestamp: Date.now(),
      type: 'error',
    });
  // Any window of the user can run a model, but nobody who only watches the run.
  if (!observer) loop.onModelCall = emit;
  // As on the previous engine, the window that started the run executes its local tools.
  if (executor && !observer)
    bindBrowserActions(loop, get().internal_executeClientTool, localOperationId);
  return loop;
};
