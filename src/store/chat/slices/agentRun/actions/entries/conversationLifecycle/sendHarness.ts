import { isHeterogeneousAgentModelId, runsExternalAgent } from '@lobechat/const';
import {
  type ChatTopic,
  type ConversationContext,
  type LobeAgentAgencyConfig,
  type SendMessageGatewayHandoff,
} from '@lobechat/types';

import { usesGoHarness } from '@/helpers/agentHarness';
import { getGatewayServerConfig } from '@/helpers/gatewayMode';
import { topicService } from '@/services/topic';
import { getAgentStoreState } from '@/store/agent';
import { topicSelectors } from '@/store/chat/selectors';
import {
  type RuntimeSelectionContext,
  selectRuntimeType,
} from '@/store/chat/slices/agentRun/actions/dispatch/agentDispatcher';
import type { ChatStore } from '@/store/chat/store';

import { pageConversationNeedsGateway } from '../pageConversation';

export function resolveComposerRuntime(options: {
  agencyConfig?: LobeAgentAgencyConfig;
  forceRuntime?: RuntimeSelectionContext['parentRuntime'];
  isGatewayMode: boolean;
  isWorkspaceAgent: boolean;
  model?: string;
  workspaceScoped?: boolean;
}) {
  const { agencyConfig, forceRuntime, isGatewayMode, isWorkspaceAgent, model, workspaceScoped } =
    options;
  // Preserve legacy desktop selection for model-only CLIs.
  const heterogeneousProvider =
    agencyConfig?.heterogeneousProvider ??
    (!isGatewayMode && isHeterogeneousAgentModelId(model) ? { type: model } : undefined);
  const runtimeType = selectRuntimeType({
    boundDeviceId: agencyConfig?.boundDeviceId,
    executionTarget: agencyConfig?.executionTarget,
    heterogeneousProvider,
    isGatewayMode,
    isWorkspaceAgent,
    parentRuntime: forceRuntime,
    workspaceScoped,
  });
  return { heterogeneousProvider, runtimeType };
}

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
    getGatewayServerConfig()?.goAgentGatewayUrl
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
 * The engine of a run, as far as this client knows. A topic it has not loaded
 * counts as one of the previous engine: a send to it is corrected by the server
 * (see {@link acceptsGatewayHandoff}). A new topic is only expected on Go. The
 * server may start it on the previous engine, which its answer then says.
 *
 * @param executorId the agent that answers: another one when it is mentioned directly
 */
export const resolveSendHarness = (
  get: () => ChatStore,
  context: ConversationContext,
  executorId: string = context.agentId,
) => {
  const { agentId, agentShareId, groupId, topicId } = context;
  const reachable = !!getGatewayServerConfig()?.goAgentGatewayUrl;
  const boundTopic: ChatTopic | undefined = topicId
    ? topicSelectors.getTopicById(topicId)(get())
    : undefined;
  const bound = topicId
    ? boundTopic?.metadata?.harness === 'go-v1'
    : // Its own agent creates the topic, whoever answers in it.
      reachable && !groupId && usesGoHarness(agentId, undefined, undefined);
  const go =
    !agentShareId && bound && !runsExternalAgent(getAgentStoreState().agentMap[executorId]);
  return { boundTopic, go, unavailable: go && !reachable };
};

/**
 * Asks the server about a topic this client has not loaded, before a run that
 * would otherwise start on this device. Returns it only when it belongs to Go.
 */
export const findUnlistedGoTopic = async (
  get: () => ChatStore,
  { agentId, agentShareId, topicId }: ConversationContext,
): Promise<ChatTopic | undefined> => {
  if (!topicId || agentShareId || !getGatewayServerConfig()?.goAgentGatewayUrl) return;
  if (topicSelectors.getTopicById(topicId)(get())) return;
  if (runsExternalAgent(getAgentStoreState().agentMap[agentId])) return;
  const topic = await topicService.getTopicDetail(topicId).catch(() => undefined);
  return topic?.metadata?.harness === 'go-v1' ? topic : undefined;
};
