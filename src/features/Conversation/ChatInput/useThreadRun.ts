import type { ConversationContext } from '@lobechat/types';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useGatewayReconnect } from '@/hooks/useGatewayReconnect';
import { useLoopBinding } from '@/hooks/useLoopBinding';
import { useChatStore } from '@/store/chat';
import { gatewayFeedSelectors } from '@/store/chat/selectors';

import { threadRuns } from '../store/loopThreadProjection';
import { loopForTopic } from './loopRun';

/**
 * Follows the turn that runs in a thread. The topic only names the one of its
 * main branch, and both may run at the same time, so a thread asks for its own
 * when it opens and whenever a run of its topic starts or ends.
 */
export const useThreadRun = ({ agentId, agentShareId, threadId, topicId }: ConversationContext) => {
  const go = useLoopBinding(agentId, topicId);
  const follows = go && !!topicId && !!threadId && !agentShareId;
  const workspaceId = useActiveWorkspaceId();
  const connected = useChatStore((s) => !!loopForTopic(s, topicId, threadId));
  const changedAt = useChatStore((s) =>
    follows
      ? Object.values(gatewayFeedSelectors.gatewayFeed(s)).reduce(
          (latest, { at, meta }) => (meta?.topicId === topicId ? Math.max(latest, at) : latest),
          0,
        )
      : 0,
  );
  const { data } = threadRuns.useReplica(
    follows && !connected
      ? { changedAt, threadId, topicId, workspaceId }
      : null,
    { revalidateOnFocus: false },
  );
  const running = data?.changedAt === changedAt ? data.runningOperation : undefined;
  useGatewayReconnect(topicId, running?.agentId === agentId ? running : undefined, agentId);
};
