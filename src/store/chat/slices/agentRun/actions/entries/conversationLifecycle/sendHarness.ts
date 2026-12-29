import { runsExternalAgent } from '@lobechat/const';
import {
  type ChatTopic,
  type ConversationContext,
  type SendMessageGatewayHandoff,
} from '@lobechat/types';

import { usesGoHarness } from '@/helpers/agentHarness';
import { getGatewayServerConfig } from '@/helpers/gatewayMode';
import { hasGoEngine, isGoOperation } from '@/helpers/topicHarness';
import { topicService } from '@/services/topic';
import { getAgentStoreState } from '@/store/agent';
import { topicSelectors } from '@/store/chat/selectors';
import { operationSelectors } from '@/store/chat/slices/operation/selectors';
import type { ChatStore } from '@/store/chat/store';

import { pageConversationNeedsGateway } from '../pageConversation';

/** Only a pre-write refusal for the very same pending send may move to the gateway.
 * Timeouts, arbitrary 412s and ordinary user retries are not handoffs. */
export function acceptsGatewayHandoff(
  error: unknown,
  pending: { agentId: string; topicId?: string | null; userMessageId: string },
) {
  const data = (
    error as
      | {
          data?: {
            code?: string;
            errorData?: Partial<SendMessageGatewayHandoff>;
            path?: string;
          };
        }
      | undefined
  )?.data;
  const refused = data?.errorData;
  return !!(
    pending.topicId &&
    pending.agentId &&
    pending.userMessageId &&
    data?.code === 'PRECONDITION_FAILED' &&
    data.path === 'aiChat.sendMessageInServer' &&
    refused?.code === 'GATEWAY_REQUIRED' &&
    refused.engine === 'go-v1' &&
    refused.writeAccepted === false &&
    refused.agentId === pending.agentId &&
    refused.topicId === pending.topicId &&
    refused.userMessageId === pending.userMessageId &&
    hasGoEngine(getGatewayServerConfig())
  );
}

/** Share visitors use their authorized mirror. Only the server may reveal their engine and endpoint. */
export const shouldUseGateway = (
  get: () => ChatStore,
  context: ConversationContext,
  go: boolean,
  agentId: string,
) =>
  go ||
  !!context.agentShareId ||
  get().isGatewayModeEnabled(agentId, context.topicId) ||
  pageConversationNeedsGateway(context);

/**
 * The engine of a run, as far as this client knows. A deployment without Go runs
 * everything on the previous engine. A topic this client has not loaded
 * counts as one of the previous engine: a send to it is corrected by the server
 * (see {@link acceptsGatewayHandoff}). A new topic is only expected on Go. The
 * server may start it on the previous engine, which its answer then says.
 *
 * @param executorId the agent that answers: another one when it is mentioned directly
 * @param startsNoRun only a run brings a topic to Go: a message alone goes where the topic is
 */
export const resolveSendHarness = (
  get: () => ChatStore,
  context: ConversationContext,
  executorId: string = context.agentId,
  startsNoRun = false,
) => {
  const { agentId, agentShareId, groupId, topicId } = context;
  const boundTopic: ChatTopic | undefined = topicId
    ? topicSelectors.getTopicById(topicId)(get())
    : undefined;
  const go =
    !agentShareId &&
    !(startsNoRun && boundTopic && boundTopic.metadata?.harness !== 'go-v1') &&
    usesGoHarness({ agentId, executorId, groupId, topicId }, boundTopic);
  return { boundTopic, go };
};

/** Whether a send waits for a run of the Go engine, or for one in a topic that has it next. */
export const waitsBehindGo = (get: () => ChatStore, context: ConversationContext) => {
  if (!context.topicId) return false;
  const running = operationSelectors.getRunningQueueBlockingOperationIds(context)(get());
  return (
    running.length > 0 &&
    (resolveSendHarness(get, context).go ||
      running.some((id) => isGoOperation(get().operations[id]?.metadata.serverOperationId)))
  );
};

/**
 * Asks the server about a topic this client has not loaded, before a run that
 * would otherwise start on this device. Returns it only when it belongs to Go.
 */
export const findUnlistedGoTopic = async (
  get: () => ChatStore,
  { agentId, agentShareId, groupId, topicId }: ConversationContext,
): Promise<ChatTopic | undefined> => {
  if (!topicId || agentShareId || !hasGoEngine(getGatewayServerConfig())) return;
  if (topicSelectors.getTopicById(topicId)(get())) return;
  if (runsExternalAgent(getAgentStoreState().agentMap[agentId])) return;
  const topic = await topicService.getTopicDetail(topicId).catch(() => undefined);
  return topic && usesGoHarness({ agentId, groupId, topicId }, topic) ? topic : undefined;
};
