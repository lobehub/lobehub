import type { ConversationContext } from '@lobechat/types';
import useSWR from 'swr';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useGatewayReconnect } from '@/hooks/useGatewayReconnect';
import { useLoopBinding } from '@/hooks/useLoopBinding';
import { gatewayKeys } from '@/libs/swr/keys';
import { createLoopClient } from '@/services/agentLoop';
import { useChatStore } from '@/store/chat';
import { gatewayFeedSelectors } from '@/store/chat/selectors';

import { loopForTopic } from './loopRun';

/**
 * Follows the turn that runs in a thread. The topic only names the one of its
 * main branch, and both may run at the same time, so a thread asks for its own
 * when it opens and whenever a run of its topic starts or ends.
 */
export const useThreadRun = ({ agentId, agentShareId, threadId, topicId }: ConversationContext) => {
  const go = useLoopBinding(agentId, topicId);
  const workspaceId = useActiveWorkspaceId();
  const connected = useChatStore((s) => !!loopForTopic(s, topicId, threadId));
  const changedAt = useChatStore((s) =>
    Object.values(gatewayFeedSelectors.gatewayFeed(s)).reduce(
      (latest, { at, meta }) => (meta?.topicId === topicId ? Math.max(latest, at) : latest),
      0,
    ),
  );
  const { data } = useSWR(
    go && topicId && threadId && !agentShareId && !connected
      ? gatewayKeys.threadRun(workspaceId, topicId, threadId, changedAt)
      : null,
    () => createLoopClient(workspaceId).threadRun({ threadId: threadId!, topicId: topicId! }),
    { revalidateOnFocus: false },
  );
  const running = data?.runningOperation;
  useGatewayReconnect(topicId, running?.agentId === agentId ? running : undefined, agentId);
};
