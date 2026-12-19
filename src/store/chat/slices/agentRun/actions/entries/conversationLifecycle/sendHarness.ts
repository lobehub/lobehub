import type { ChatTopic, ConversationContext } from '@lobechat/types';

import { usesGoHarness } from '@/helpers/agentHarness';
import { getGatewayServerConfig } from '@/helpers/gatewayMode';
import { topicService } from '@/services/topic';
import { topicSelectors } from '@/store/chat/selectors';
import type { ChatStore } from '@/store/chat/store';

import { pageConversationNeedsGateway } from '../pageConversation';
import { resolveExistingTopicForRun } from '../resolveExistingTopic';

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
