import type { ChatStore } from '@/store/chat/store';

export const turnForTopic = (
  state: Pick<ChatStore, 'gatewayConnections'>,
  topicId?: string | null,
  threadId?: string | null,
) => {
  if (!topicId) return;
  for (const connection of Object.values(state.gatewayConnections ?? {})) {
    const turn = connection.getTurn?.();
    if (turn?.topicId === topicId && (turn.threadId ?? null) === (threadId ?? null)) return turn;
  }
};
