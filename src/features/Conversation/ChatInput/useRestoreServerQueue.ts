import type { ConversationContext } from '@lobechat/types';
import { useEffect, useRef } from 'react';

import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { restoreServerQueuedMessages } from '@/store/chat/slices/agentRun/actions/transports/gateway/serverSteerQueue';
import { useServerConfigStore } from '@/store/serverConfig';

/**
 * Show the follow-ups still queued on the server for this conversation when it
 * opens — also when nothing runs, e.g. after a queued next turn failed to
 * start and they went back to the queue. A running conversation reloads them
 * on reconnect as well; both add each follow-up once.
 */
export const useRestoreServerQueue = (context: ConversationContext, enabled: boolean) => {
  const { agentId, threadId, topicId } = context;
  const mayUseLoop = useServerConfigStore(
    (state) => !state.serverConfigInit || !!state.serverConfig?.goAgentGatewayUrl,
  );
  const legacy = useChatStore((state) => {
    if (!topicId) return false;
    const topic = topicSelectors.getTopicById(topicId)(state);
    // On a dual deployment, wait for the binding before touching the legacy queue.
    // An old operation can still own that queue after a one-way upgrade.
    if (!topic) return !mayUseLoop;
    const running = topic.metadata?.runningOperation;
    return running ? running.engine !== 'go-v1' : topic.metadata?.harness !== 'go-v1';
  });
  // Read once per conversation: the object's identity changes on unrelated updates.
  const contextRef = useRef(context);
  contextRef.current = context;
  useEffect(() => {
    if (!enabled || !legacy || !agentId || !topicId || threadId) return;
    void restoreServerQueuedMessages(useChatStore.getState, contextRef.current);
  }, [enabled, legacy, agentId, threadId, topicId]);
};
