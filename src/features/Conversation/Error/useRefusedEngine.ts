import { contextSelectors, useConversationStore } from '@/features/Conversation/store';
import { useTurnBinding } from '@/hooks/useTurnBinding';

import { readSwitchHint } from '../ChatInput/utils';

/**
 * The topic whose engine refused to start this turn, while the topic is still on that engine.
 * Afterwards a retry is enough.
 */
export const useRefusedEngine = (errorMessage?: string) => {
  const agentId = useConversationStore(contextSelectors.agentId);
  const topicId = useConversationStore(contextSelectors.topicId);
  const nextOnGo = useTurnBinding(agentId, topicId);
  if (!topicId || !nextOnGo || !readSwitchHint(errorMessage).canSwitchEngine) return;
  return topicId;
};
