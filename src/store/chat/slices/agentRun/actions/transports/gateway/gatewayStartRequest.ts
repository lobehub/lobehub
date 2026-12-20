import type { ConnectionStatus } from '@lobechat/agent-gateway-client';
import type {
  AgentHarness,
  ConversationContext,
  ExecAgentResult,
  UIChatMessage,
} from '@lobechat/types';
import { nanoid } from 'nanoid';

import { getGatewayServerConfig, operationGatewayUrl } from '@/helpers/gatewayMode';
import { createLoopClient } from '@/services/agentLoop';
import { aiAgentService } from '@/services/aiAgent';
import { shareChatService } from '@/services/shareChat';
import { topicSelectors } from '@/store/chat/selectors';
import type { ChatStore } from '@/store/chat/store';

/** Existing topics can be upgraded by another tab or a workspace editor.
 * Persist the confirmed binding across sidebar and detail caches. A late
 * legacy admission must never undo a newer binding. */
export function rememberAdmittedHarness(
  state: ChatStore,
  context: Pick<ConversationContext, 'agentShareId' | 'topicId'>,
  result: Pick<ExecAgentResult, 'engine' | 'topicId'>,
) {
  const { topicId } = result;
  if (result.engine !== 'go-v1' || context.agentShareId || !topicId || context.topicId !== topicId)
    return;
  const topic = topicSelectors.getTopicById(topicId)(state);
  if (!topic || topic.metadata?.harness === 'go-v1') return;
  state.internal_dispatchTopic({
    id: topicId,
    type: 'updateTopic',
    value: { metadata: { ...topic.metadata, harness: 'go-v1' } },
  });
}

/** The optimistic user and assistant are already in the list at send time.
 * Only the exact persisted parent can supply the revision that the user saw.
 * The first message on a new thread also has a parent, but belongs to a
 * different branch. A missing revision is not the same as revision zero. */
export const branchPrecondition = (
  messages:
    readonly Pick<UIChatMessage, 'id' | 'metadata' | 'role' | 'topicId' | 'threadId'>[] | undefined,
  context: Pick<ConversationContext, 'isNew' | 'topicId' | 'threadId'>,
  parentId?: string,
): { historyRev?: number } => {
  if (!context.topicId || context.isNew || !parentId) return {};
  const parent = messages?.findLast((message) => message.id === parentId);
  if (
    parent?.role !== 'assistant' ||
    // Older transcript copies still carry their source branch's revision.
    parent.metadata?.copied ||
    parent.topicId !== context.topicId ||
    (parent.threadId ?? null) !== (context.threadId ?? null)
  )
    return {};
  const historyRev = parent.metadata?.loopHistoryRev;
  return typeof historyRev === 'number' && Number.isSafeInteger(historyRev) && historyRev >= 0
    ? { historyRev }
    : {};
};

export const requireOperationGateway = (
  engine?: AgentHarness,
  agentShareId?: string,
  visitor?: { gatewayUrl?: string; scope?: string },
): string => {
  if (engine === 'go-v1' && agentShareId) {
    if (visitor?.scope !== 'visitor' || !visitor.gatewayUrl)
      throw new Error('Missing authorized visitor gateway');
    return visitor.gatewayUrl;
  }
  const url = operationGatewayUrl(getGatewayServerConfig(), engine);
  if (!url) throw new Error(`[Gateway] No endpoint for ${engine ?? 'legacy'} operation`);
  return url;
};

/** A topic can change owners while a tab is suspended. Never send a new
 * engine's credentials to the previous run's socket. */
export const refreshOperationTicket = async (
  topicId: string,
  agentShareId?: string,
  engine: AgentHarness = 'legacy',
  operationId?: string,
) => {
  const refreshed: {
    gatewayUrl?: string;
    engine?: AgentHarness;
    token: string;
    scope?: string;
    operationId?: string;
  } = agentShareId
    ? await shareChatService.refreshGatewayToken(agentShareId, topicId)
    : await aiAgentService.refreshGatewayToken(topicId);
  if ((refreshed.engine ?? 'legacy') !== engine) {
    throw new Error('[Gateway] The running operation changed engines');
  }
  if (operationId && refreshed.operationId && operationId !== refreshed.operationId) {
    throw new Error('[Gateway] A newer operation owns this topic');
  }
  const visitorGateway =
    agentShareId && engine === 'go-v1'
      ? requireOperationGateway(engine, agentShareId, refreshed)
      : undefined;
  return {
    token: refreshed.token,
    observer: refreshed.scope === 'workspace' || !!visitorGateway,
    visitorGateway,
  };
};

/**
 * Interrupts a gateway operation and rejects when its physical shutdown is unconfirmed.
 *
 * Device confirmation is authoritative for local heterogeneous agents because
 * their server runtime may already be absent while the native process still
 * needs to release its writer. Other runtimes fall back to the service result.
 */
export const interruptGatewayTaskOrThrow = async (
  params: Parameters<typeof aiAgentService.interruptTask>[0],
  run?: Pick<ExecAgentResult, 'engine' | 'turnId' | 'generation'>,
  share?: { agentShareId?: string; topicId: string },
): Promise<void> => {
  if (share?.agentShareId && params.operationId) {
    await shareChatService
      .interruptTask(share.agentShareId, share.topicId, params.operationId)
      .catch((err) => console.error('[Gateway] share interruptTask failed:', err));
    return;
  }
  if (run?.engine === 'go-v1' && run.turnId) {
    await createLoopClient().command(run.turnId, {
      commandId: nanoid(),
      generation: run.generation,
      kind: 'stop',
    });
    return;
  }
  const result = await aiAgentService.interruptTask(params);
  const cancellationConfirmed = result.deviceCancellationConfirmed ?? result.success;

  if (!cancellationConfirmed) {
    throw new Error(
      `Gateway operation ${params.operationId ?? 'unknown'} cancellation unconfirmed`,
    );
  }
};

const GATEWAY_CONNECT_WAIT_MS = 5000;

/** Resolve once the connection reads `connected`, or after a bounded wait. */
export const waitForGatewayConnected = async (
  readStatus: () => ConnectionStatus | undefined,
): Promise<boolean> => {
  const deadline = Date.now() + GATEWAY_CONNECT_WAIT_MS;
  while (readStatus() !== 'connected' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return readStatus() === 'connected';
};
