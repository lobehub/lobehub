import { isHeterogeneousAgentModelId } from '@lobechat/const';
import {
  type ChatTopic,
  type ConversationContext,
  type LobeAgentAgencyConfig,
  LocalExecutionHeterogeneousAgentTypeSchema,
  type SendMessageGatewayHandoff,
} from '@lobechat/types';

import { usesGoHarness } from '@/helpers/agentHarness';
import { getGatewayServerConfig } from '@/helpers/gatewayMode';
import { topicService } from '@/services/topic';
import { topicSelectors } from '@/store/chat/selectors';
import {
  type RuntimeSelectionContext,
  selectRuntimeType,
} from '@/store/chat/slices/agentRun/actions/dispatch/agentDispatcher';
import type { ChatStore } from '@/store/chat/store';

import { pageConversationNeedsGateway } from '../pageConversation';
import { resolveExistingTopicForRun } from '../resolveExistingTopic';

/** A bound external CLI always executes via the selected Go device. The
 * server verifies registration, ownership and the signed-in launch profile. */
export function externalLoopDevice(
  agency: LobeAgentAgencyConfig | undefined,
  model: string | undefined,
  desktopId: string | undefined,
) {
  const provider = agency?.heterogeneousProvider;
  const type = provider?.type ?? (isHeterogeneousAgentModelId(model) ? model : undefined);
  if (!type) return;
  const target = agency?.executionTarget;
  const deviceId = agency?.boundDeviceId || (target !== 'device' ? desktopId : undefined);
  const unsupported =
    !deviceId ||
    target === 'sandbox' ||
    target === 'none' ||
    !LocalExecutionHeterogeneousAgentTypeSchema.safeParse(type).success ||
    provider?.authMode === 'api' ||
    !!provider?.apiConfig ||
    !!provider?.command ||
    !!provider?.args?.length ||
    !!Object.keys(provider?.env ?? {}).length ||
    !!provider?.platformAgentId ||
    !!provider?.externalAgentId;
  return { deviceId, unsupported };
}

export function resolveComposerRuntime(options: {
  agencyConfig?: LobeAgentAgencyConfig;
  desktopId?: string;
  forceRuntime?: RuntimeSelectionContext['parentRuntime'];
  go: boolean;
  isGatewayMode: boolean;
  isWorkspaceAgent: boolean;
  model?: string;
  workspaceScoped?: boolean;
}) {
  const {
    agencyConfig,
    desktopId,
    forceRuntime,
    go,
    isGatewayMode,
    isWorkspaceAgent,
    model,
    workspaceScoped,
  } = options;
  // Preserve legacy desktop selection for model-only CLIs. A Go topic must
  // instead have the server authorize its device, including on desktop.
  const heterogeneousProvider =
    agencyConfig?.heterogeneousProvider ??
    (!isGatewayMode && isHeterogeneousAgentModelId(model) ? { type: model } : undefined);
  const external = go
    ? externalLoopDevice(agencyConfig, model, workspaceScoped ? undefined : desktopId)
    : undefined;
  const runtimeType: ReturnType<typeof selectRuntimeType> = external
    ? 'gateway'
    : selectRuntimeType({
        boundDeviceId: agencyConfig?.boundDeviceId,
        executionTarget: agencyConfig?.executionTarget,
        heterogeneousProvider,
        isGatewayMode,
        isWorkspaceAgent,
        parentRuntime: forceRuntime,
        workspaceScoped,
      });
  return { external, heterogeneousProvider, runtimeType };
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

/** A deep link may name a topic outside the paginated sidebar. Resolve its
 * owner before a local runner (or a direct mention) can write a legacy turn.
 */
export const resolveSendHarness = async (get: () => ChatStore, context: ConversationContext) => {
  const { agentId, agentShareId, topicId } = context;
  const config = getGatewayServerConfig();
  let boundTopic: ChatTopic | undefined = topicId
    ? topicSelectors.getTopicById(topicId)(get())
    : undefined;

  if (topicId && !boundTopic && !agentShareId && config?.goAgentGatewayUrl) {
    boundTopic = await resolveExistingTopicForRun({
      fetchTopicDetail: (id) => topicService.getTopicDetail(id),
      isHetero: false,
      storeTopic: undefined,
      topicId,
    });
    if (!boundTopic) return { boundTopic, go: false, unavailable: true };
  }

  const go = !agentShareId && usesGoHarness(agentId, topicId, boundTopic?.metadata?.harness);
  return { boundTopic, go, unavailable: go && !config?.goAgentGatewayUrl };
};
