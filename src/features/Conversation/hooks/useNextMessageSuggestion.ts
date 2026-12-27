import { useMemo } from 'react';

import { getDraft } from '@/features/ChatInput/draftStorage';
import { useNextMessageSuggestionAvailable } from '@/hooks/useNextMessageSuggestionAvailable';
import { useChatStore } from '@/store/chat';
import { useNextMessageSuggestionStore } from '@/store/nextMessageSuggestion';
import { useUserStore } from '@/store/user';
import { systemAgentSelectors } from '@/store/user/selectors';

import { toChatInputMessages } from '../ChatInput/utils';
import { type ConversationHooks } from '../types';

interface UseNextMessageSuggestionParams {
  agentId: string | undefined;
  /** `messageMapKey` of the conversation, which is also its composer's draft key. */
  conversationKey: string | undefined;
  /** False where the user cannot write a next message, so a guess would be paid for and never seen. */
  enabled?: boolean;
  topicId: string | undefined;
}

/**
 * Predicts the user's next message each time a reply finishes; the composer
 * shows it while empty (`useNextMessageGhost`). One model call per finished
 * reply, never per keystroke.
 *
 * Compose it LAST in `mergeConversationHooks`, like `useChatFollowUp`: a send
 * that an earlier validator blocks must keep the suggestion.
 */
export const useNextMessageSuggestion = ({
  agentId,
  conversationKey,
  enabled = true,
  topicId,
}: UseNextMessageSuggestionParams): ConversationHooks => {
  const available = useNextMessageSuggestionAvailable();
  const config = useUserStore(systemAgentSelectors.nextMessageSuggestion);
  const { enabled: switchedOn, model, provider } = config;

  return useMemo<ConversationHooks>(() => {
    if (!available || !enabled || !switchedOn || !model || !provider) return {};
    if (!conversationKey || !topicId) return {};

    const drop = async () => {
      useNextMessageSuggestionStore.getState().dismiss(conversationKey, 'sent');
    };

    return {
      onAssistantTurnSettled: async (_messageId, { reason }) => {
        // The user cut the reply off: they know what they want to say next.
        if (reason === 'stopped') return;
        // Already writing the next message, or one is already waiting to go out.
        if (getDraft(conversationKey)) return;

        const state = useChatStore.getState();
        if (state.queuedMessages[conversationKey]?.length) return;

        const messages = state.dbMessagesMap[conversationKey] ?? [];
        const turnId = messages.findLast(({ role }) => role === 'user')?.id;
        if (!turnId || messages.at(-1)?.error) return;

        await useNextMessageSuggestionStore.getState().request(conversationKey, {
          agentId,
          messages: toChatInputMessages(messages),
          model,
          provider,
          topicId,
          turnId,
        });
      },
      onBeforeContinue: drop,
      onBeforeRegenerate: drop,
      onBeforeSendMessage: drop,
    };
  }, [agentId, available, conversationKey, enabled, model, provider, switchedOn, topicId]);
};
