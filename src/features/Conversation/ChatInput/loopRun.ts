import type { ChatStore } from '@/store/chat/store';

export const loopForTopic = (
  state: Pick<ChatStore, 'gatewayConnections'>,
  topicId?: string | null,
  threadId?: string | null,
) => {
  if (!topicId) return;
  for (const connection of Object.values(state.gatewayConnections ?? {})) {
    const loop = connection.getLoop?.();
    if (loop?.topicId === topicId && (loop.threadId ?? null) === (threadId ?? null)) return loop;
  }
};
