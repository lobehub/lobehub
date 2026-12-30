import { AGENT_CHAT_TOPIC_URL, AGENT_CHAT_URL } from '@lobechat/const';

import { useChatStore } from '@/store/chat';

/**
 * Where leaving the document pages goes: the conversation they were opened from, or the agent's
 * start page when there was none. The chat store keeps that conversation while its agent stays open.
 */
export const useAgentChatPath = (agentId: string): string => {
  const topicId = useChatStore((s) => (s.activeAgentId === agentId ? s.activeTopicId : undefined));

  return topicId ? AGENT_CHAT_TOPIC_URL(agentId, topicId) : AGENT_CHAT_URL(agentId);
};
