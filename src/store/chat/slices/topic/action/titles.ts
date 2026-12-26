import { TRACING_SCENARIOS } from '@lobechat/const';
import {
  chainSummaryTitle,
  TOPIC_TITLE_JSON_SCHEMA,
  TOPIC_TITLE_PROMPT_VERSION,
} from '@lobechat/prompts';
import { RequestTrigger, type UIChatMessage } from '@lobechat/types';

import { LOADING_FLAT } from '@/const/message';
import { aiChatService } from '@/services/aiChat';
import { messageService } from '@/services/message';
import { topicService } from '@/services/topic';
import type { ChatStore } from '@/store/chat';
import {
  isAudioOnlyFirstUserMessage,
  normalizeTopicTitleMessages,
} from '@/store/chat/utils/topicTitle';
import { useUserStore } from '@/store/user';
import { systemAgentSelectors, userGeneralSettingsSelectors } from '@/store/user/selectors';

import { topicSelectors } from '../selectors';

export const createTopicTitleActions = (get: () => ChatStore) => {
  const summarizingTopicTitleIds = new Set<string>();
  const summaryTopicTitle = async (topicId: string, messages: UIChatMessage[]): Promise<void> => {
    const { internal_updateTopicTitleInSummary } = get();
    const topic =
      topicSelectors.getTopicById(topicId)(get()) ?? (await topicService.getTopicDetail(topicId));
    if (!topic) return;

    const messagesForTitle = normalizeTopicTitleMessages(messages);

    // A voice-only first message has no text until the assistant responds. Do not
    // replace the visible default title with a loading placeholder for an empty
    // summary request; the run lifecycle retries with the completed reply.
    const hasTextContent = messagesForTitle.some((message) => {
      const content = message.content?.trim();
      return !!content && !(message.role === 'assistant' && content === LOADING_FLAT);
    });
    if (!hasTextContent && isAudioOnlyFirstUserMessage(messagesForTitle)) return;
    if (summarizingTopicTitleIds.has(topicId)) return;

    summarizingTopicTitleIds.add(topicId);

    // Keep an optimistic title like "阅读下面..." stable while AI rename runs;
    // otherwise the sidebar flickers `title -> ... -> final title`.
    const shouldShowPlaceholder = !topic.title || topic.title === LOADING_FLAT;

    if (shouldShowPlaceholder) internal_updateTopicTitleInSummary(topicId, LOADING_FLAT);

    const restorePreviousTitle = () => {
      if (shouldShowPlaceholder) internal_updateTopicTitleInSummary(topicId, topic.title);
    };

    // Get current agent for topic
    const { model, provider } = systemAgentSelectors.topic(useUserStore.getState());

    // Structured generation, the same way `SystemAgentService.generateTopicTitle`
    // does it: the chain asks for `TOPIC_TITLE_JSON_SCHEMA`, so read the title
    // off the parsed object. Streaming a completion here used to write the raw
    // answer to `topic.title`, which named topics `{"title":"简单问候"}`.
    try {
      const { data } = await aiChatService.generateJSON(
        {
          ...chainSummaryTitle(
            messagesForTitle,
            userGeneralSettingsSelectors.currentResponseLanguage(useUserStore.getState()),
          ),
          metadata: { topicId, trigger: RequestTrigger.TopicTitle },
          model,
          provider,
          schema: TOPIC_TITLE_JSON_SCHEMA,
          tracing: {
            promptVersion: TOPIC_TITLE_PROMPT_VERSION,
            scenario: TRACING_SCENARIOS.TopicTitle,
            schemaName: TOPIC_TITLE_JSON_SCHEMA.name,
            topicId,
          },
        },
        new AbortController(),
      );

      const title = (data as { title?: string } | undefined)?.title?.trim();
      // An empty result must not blank the title — the placeholder would
      // otherwise stay in the sidebar forever.
      if (!title) return restorePreviousTitle();

      await get().internal_updateTopic(topicId, { title });
    } catch (error) {
      console.error('[summaryTopicTitle] failed to generate a title:', error);
      restorePreviousTitle();
    } finally {
      summarizingTopicTitleIds.delete(topicId);
    }
  };
  const autoRenameTopicTitle = async (id: string, topicAgentId?: string): Promise<void> => {
    const { activeAgentId, summaryTopicTitle } = get();
    const agentId = topicAgentId ?? activeAgentId;

    const messages = await messageService.getMessages({ agentId, topicId: id });

    await summaryTopicTitle(id, messages);
  };

  return { summaryTopicTitle, autoRenameTopicTitle };
};
