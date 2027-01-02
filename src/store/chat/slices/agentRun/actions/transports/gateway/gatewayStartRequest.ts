import type { ConnectionStatus } from '@lobechat/agent-gateway-client';
import type {
  AgentHarness,
  ChatTopicMetadata,
  ConversationContext,
  ExecAgentResult,
  ModelWait,
} from '@lobechat/types';
import { nanoid } from 'nanoid';

import { usesGoHarness } from '@/helpers/agentHarness';
import { getGatewayServerConfig, operationGatewayUrl } from '@/helpers/gatewayMode';
import { aiAgentService } from '@/services/aiAgent';
import { createTurnClient } from '@/services/goAgentRuntime';
import { topicSelectors } from '@/store/chat/selectors';
import type { ChatStore } from '@/store/chat/store';

/** What a topic records once its round started: more only when the Go engine took it. */
export const admittedMetadata = (
  metadata: ChatTopicMetadata | undefined,
  { engine, harnessUpgrade }: Pick<ExecAgentResult, 'engine' | 'harnessUpgrade'>,
): ChatTopicMetadata | undefined =>
  engine === 'go-v1'
    ? { ...metadata, harness: engine, ...(harnessUpgrade && { harnessUpgrade }) }
    : metadata;

/**
 * The answer of a start says which engine took it. Another tab, a workspace editor or the agent may
 * have switched the topic: then what this client knows about it is read again.
 */
export function rememberAdmittedHarness(
  state: ChatStore,
  context: Pick<ConversationContext, 'agentId' | 'groupId' | 'topicId'>,
  result: Pick<ExecAgentResult, 'engine' | 'harnessUpgrade' | 'topicId'>,
) {
  const { topicId } = result;
  if (!topicId || context.topicId !== topicId) return;
  const topic = topicSelectors.getTopicById(topicId)(state);
  if (!topic) return;
  const isGo = result.engine === 'go-v1';
  if (usesGoHarness(context, topic) !== isGo)
    void state.refreshTopicDetail(topicId, true).catch(() => undefined);
  if (isGo && topic.metadata?.harness !== 'go-v1')
    state.internal_dispatchTopic({
      id: topicId,
      type: 'updateTopic',
      value: { metadata: admittedMetadata(topic.metadata, result) },
    });
}

export const requireOperationGateway = (engine?: AgentHarness): string => {
  const url = operationGatewayUrl(getGatewayServerConfig(), engine);
  if (!url) throw new Error(`[Gateway] No endpoint for ${engine ?? 'legacy'} operation`);
  return url;
};

/** A topic can change owners while a tab is suspended. Never send a new
 * engine's credentials to the previous run's socket. */
export const refreshOperationTicket = async (
  topicId: string,
  engine: AgentHarness = 'legacy',
  operationId?: string,
  threadId?: string | null,
) => {
  const refreshed: {
    gatewayUrl?: string;
    engine?: AgentHarness;
    modelWait?: ModelWait | null;
    token: string;
    scope?: string;
    operationId?: string;
  } =
    engine === 'go-v1' && threadId && operationId
      ? await aiAgentService.refreshGatewayToken(topicId, { threadId, operationId })
      : await aiAgentService.refreshGatewayToken(topicId);
  if ((refreshed.engine ?? 'legacy') !== engine) {
    throw new Error('[Gateway] The running operation changed engines');
  }
  if (operationId && refreshed.operationId && operationId !== refreshed.operationId) {
    throw new Error('[Gateway] A newer operation owns this topic');
  }
  const { modelWait } = refreshed;
  return {
    /** Of the previous engine: the view of a Go turn has its own. The topic may run something else. */
    modelWait:
      !modelWait || modelWait.llmCallId?.startsWith(`${operationId}:`) ? modelWait : undefined,
    token: refreshed.token,
    observer: refreshed.scope === 'workspace',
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
): Promise<void> => {
  if (run?.engine === 'go-v1') {
    // Stop is scoped to the operation the user saw, even if the topic runs a newer one.
    if (!params.operationId || run.turnId !== params.operationId)
      throw new Error('[Gateway] Missing Go operation or turn to cancel');
    await createTurnClient().command(run.turnId, { commandId: nanoid(), kind: 'stop' });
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
