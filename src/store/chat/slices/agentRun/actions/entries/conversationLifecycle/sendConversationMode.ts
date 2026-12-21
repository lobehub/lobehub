import type { ChatTopic, ConversationMode, UIChatMessage } from '@lobechat/types';

export const getSendConversationMode = (
  _agentId: string,
  _topic?: Pick<ChatTopic, 'metadata'>,
  _history: Pick<UIChatMessage, 'role' | 'metadata'>[] = [],
): ConversationMode => 'agent';
