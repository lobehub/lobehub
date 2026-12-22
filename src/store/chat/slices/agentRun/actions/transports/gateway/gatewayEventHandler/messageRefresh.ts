import type { ConversationContext, UIChatMessage } from '@lobechat/types';

import { readConversationMessages } from '@/helpers/conversationMessageRead';
import type { ChatStore } from '@/store/chat/store';

/**
 * Fetch messages from DB and replace them in the chat store's dbMessagesMap.
 * This updates the ConversationArea component via React subscription:
 *   dbMessagesMap → ConversationArea (messages prop) → ConversationStore → UI
 *
 * `snapshotGeneration` drops a fetch that lost the race against a newer
 * snapshot on the same handler (unqueued `step_start` vs in-flight `tool_end`).
 * Last-write-wins would otherwise paint the older list over the next step.
 *
 * A dropped fetch returns `undefined` so callers that resolve an assistant id
 * from the result (hetero / old-server `stream_start`) keep the current id
 * instead of steering later chunks onto a row the store no longer has.
 */
export const fetchAndReplaceMessages = async (
  get: () => ChatStore,
  context: ConversationContext,
  options?: {
    /**
     * Mid-stream refetches (stream_start / tool_end / step_complete) skip the
     * server-side Work-summary assembly — each tool round would otherwise
     * re-run the per-type Work queries. `preserveWorks` grafts the
     * already-rendered works back so chips don't flicker; the terminal
     * agent_runtime_end refetch recomputes them for real.
     */
    skipWorks?: boolean;
    snapshotGeneration?: { current: number };
    /** Checked after the read: a newer operation took the conversation, so keep its list. */
    isSuperseded?: () => boolean;
  },
): Promise<UIChatMessage[] | undefined> => {
  const skipWorks = options?.skipWorks;
  const snapshotGeneration = options?.snapshotGeneration;
  const started = snapshotGeneration?.current;
  const messages = await readConversationMessages(skipWorks ? { ...context, skipWorks } : context);
  if (options?.isSuperseded?.()) return undefined;
  if (snapshotGeneration && snapshotGeneration.current !== started) return undefined;
  if (snapshotGeneration) snapshotGeneration.current += 1;
  get().replaceMessages(messages, { context, preserveWorks: skipWorks });
  return messages;
};

type GatewayMessageLike = { id: string; role?: string };
export const findNextAssistantMessageId = (
  messages: GatewayMessageLike[] | undefined,
  currentAssistantMessageId: string,
) => {
  if (!messages?.length) return;

  const currentIndex = messages.findIndex((message) => message.id === currentAssistantMessageId);
  if (currentIndex === -1) return;

  for (let index = currentIndex + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role === 'assistant') {
      return message.id;
    }
  }
};
