import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { AgentRuntimeErrorType, type ExecAgentResult } from '@lobechat/types';

import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { createTurnClient } from '@/services/goAgentRuntime';
import type { ChatStore } from '@/store/chat/store';
import { beginTurnTiming, resumeTurnTiming } from '@/utils/turnBrowserTiming';

import type { ExecuteGatewayAgentParams } from './executeGatewayAgentParams';
import type { ConnectGatewayParams } from './gatewayConnection';
import { bindBrowserActions } from './turnBrowserActions';
import { TurnSubscription } from './turnSubscription';

export function measureTurnStart({
  browserSubmittedAt,
  context,
  precreatedResult,
}: ExecuteGatewayAgentParams) {
  if (browserSubmittedAt === undefined || context.agentShareId || precreatedResult) return;
  const workspaceId = getActiveWorkspaceId();
  const requestAt = performance.now();
  return ({ operationId, assistantMessageId, engine }: ExecAgentResult) => {
    if (engine !== 'go-v1') return;
    beginTurnTiming(operationId, assistantMessageId, browserSubmittedAt, requestAt, (timing) =>
      createTurnClient(workspaceId).timing(operationId, timing),
    );
  };
}

export const createTurnSession = (
  get: () => ChatStore,
  params: ConnectGatewayParams,
  emit: (event: AgentStreamEvent) => void,
  onParked: () => void,
) => {
  const { answered, executor, localOperationId, observer, operationId, topicId } = params;
  const context = localOperationId ? get().operations?.[localOperationId]?.context : undefined;
  const workspaceId = getActiveWorkspaceId();
  if (!observer) {
    resumeTurnTiming(operationId, (timing) =>
      createTurnClient(workspaceId).timing(operationId, timing),
    );
  }
  const turn = new TurnSubscription(
    operationId,
    topicId,
    emit,
    createTurnClient(workspaceId),
    context?.threadId,
    answered,
  );
  turn.onParked = onParked;
  // The previous engine says it with this error. The message has the details.
  turn.onClientWait = () =>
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
  if (!observer) turn.onModelCall = emit;
  // As on the previous engine, the window that started the run executes its local tools.
  if (executor && !observer)
    bindBrowserActions(turn, get().internal_executeClientTool, localOperationId);
  return turn;
};
