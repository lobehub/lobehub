import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { ChatTopic, ConversationContext, ExecAgentResult } from '@lobechat/types';
import { delay } from 'es-toolkit';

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

/** A follow-up is accepted into the current inbox, then started in a separate
 * operation by the outbox. Discover that handoff without keeping a socket
 * around after the first operation has stopped. */
export const followQueuedTurn = async (
  get: () => ChatStore,
  loop: Pick<LoopSubscription, 'client' | 'operationId' | 'topicId'>,
  context: Partial<ConversationContext>,
  workspaceId: string | null,
  successorTurnId?: string,
) => {
  const { agentId, workspaceSlug } = context;
  if (!agentId) return;
  const { operationId, topicId } = loop;
  const visible = () =>
    getActiveWorkspaceId() === workspaceId &&
    (!get().activeTopicId || get().activeTopicId === topicId);
  for (const wait of [180, 500, 1200, 2800, 5000, 10_000, 15_000]) {
    await delay(wait);
    if (!visible()) return;
    if (!successorTurnId) {
      const view = await loop.client.view(operationId);
      if (view.operationId !== operationId || view.scope !== 'owner') return;
      if (!view.successorTurnId) {
        if (view.pendingFollowUp === false) return;
        continue;
      }
      successorTurnId = view.successorTurnId;
    }
    if (!visible()) return;
    if (context.threadId) {
      const { threadId } = context;
      const { runningOperation: thread } = await loop.client.actions(topicId, threadId);
      if (!visible()) return;
      if (thread?.operationId === operationId) continue;
      await get().refreshMessages({
        agentId,
        topicId,
        threadId,
        workspaceSlug,
        scope: context.scope,
      });
      if (
        visible() &&
        thread?.threadId === threadId &&
        thread.topicId === topicId &&
        thread.agentId === agentId &&
        thread.engine === 'go-v1' &&
        thread.turnId === successorTurnId &&
        thread.operationId === successorTurnId
      )
        await get().reconnectToGatewayOperation({ ...thread, workspaceSlug });
      return;
    }
    const topic = (await get().refreshTopicDetail(topicId, true)) as ChatTopic | undefined;
    if (!visible()) return;
    const meta = topic?.metadata ?? get().topicDetailMap?.[topicId]?.metadata;
    const running = meta?.runningOperation;
    // An immediate successor may already be complete before its socket opens.
    if (
      running?.operationId === operationId ||
      (!running && meta?.lastSettledOperationId === operationId)
    )
      continue;
    await get().refreshMessages({ agentId, topicId });
    if (
      !visible() ||
      !running ||
      running.engine !== 'go-v1' ||
      (running.threadId ?? null) !== (context.threadId ?? null) ||
      (running.turnId ?? running.operationId) !== successorTurnId
    )
      return;
    await get().reconnectToGatewayOperation({
      ...running,
      agentId,
      topicId,
      workspaceSlug,
    });
    return;
  }
};

export const createLoopSession = (
  get: () => ChatStore,
  params: ConnectGatewayParams,
  emit: (event: AgentStreamEvent) => void,
) => {
  const { localOperationId, observer, operationId, topicId } = params;
  const context = localOperationId ? get().operations?.[localOperationId]?.context : undefined;
  const workspaceId = getActiveWorkspaceId();
  if (!observer && !params.agentShareId && !context?.agentShareId) {
    resumeLoopTiming(operationId, (timing) =>
      createLoopClient(workspaceId).timing(operationId, timing),
    );
  }
  let handedOff = false;
  const loop = new LoopSubscription(
    operationId,
    topicId,
    (event) => {
      const view = loop.getSnapshot();
      if (
        !observer &&
        !handedOff &&
        view?.scope === 'owner' &&
        (view.pendingFollowUp || view.successorTurnId) &&
        event.type === 'agent_runtime_end' &&
        (!event.operationId || event.operationId === operationId)
      ) {
        handedOff = true;
        void followQueuedTurn(get, loop, context ?? {}, workspaceId, view.successorTurnId).catch(
          () => {},
        );
      }
      emit(event);
    },
    undefined,
    context?.threadId,
  );
  if (!observer)
    bindBrowserActions(loop, get().internal_executeClientTool, localOperationId, !!params.executor);
  return loop;
};
