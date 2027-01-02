import type { TopicBatchDeleteScope } from '@/services/topic';
import { topicService } from '@/services/topic';
import type { ChatStore } from '@/store/chat';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import type { ChatTopic } from '@/types/topic';

import { topicSelectors } from '../selectors';

export interface RemoveUnstarredTopicOptions {
  /** Restrict the bulk delete to topics created by the signed-in user. */
  onlyOwn?: boolean;
}

export const createTopicRemovalActions = ({
  get,
  removeTopicDetails,
}: {
  get: () => ChatStore;
  removeTopicDetails: (predicate: (topic: ChatTopic) => boolean) => void;
}) => {
  const removeSessionTopics = async (scope: TopicBatchDeleteScope = 'own'): Promise<void> => {
    const { switchTopic, activeAgentId, refreshTopic } = get();
    if (!activeAgentId) return;

    await topicService.removeTopicsByAgentId(activeAgentId, scope);
    removeTopicDetails((topic) => topic.sessionId === activeAgentId);
    await refreshTopic();
    // drop every deleted topic's message cache (all belong to this agent)
    void get().evictConversationMessages((ctx) => ctx.agentId === activeAgentId);

    // switch to default topic
    switchTopic(null);
  };

  const removeGroupTopics = async (
    groupId: string,
    scope: TopicBatchDeleteScope = 'own',
  ): Promise<void> => {
    const { switchTopic, refreshTopic } = get();

    await topicService.removeTopicsByGroupId(groupId, scope);
    // Topic detail rows don't carry their group id, so the safe invalidation
    // boundary for a group-wide delete is the whole by-id detail cache.
    removeTopicDetails(() => true);
    await refreshTopic();
    // drop every deleted topic's message cache (all belong to this group)
    void get().evictConversationMessages((ctx) => ctx.groupId === groupId);

    // switch to default topic
    switchTopic(null);
  };

  const removeAllTopics = async (): Promise<void> => {
    const { refreshTopic } = get();

    await topicService.removeAllTopic();
    removeTopicDetails(() => true);
    await refreshTopic();
    // every topic is gone — wipe every persisted transcript
    void get().evictConversationMessages();
  };

  const removeTopic = async (id: string, removeFiles?: boolean): Promise<void> => {
    const { activeAgentId, activeGroupId, activeTopicId, switchTopic, refreshTopic } = get();

    // remove topic (and optionally its uploaded attachments)
    await topicService.removeTopic(id, removeFiles);
    get().internal_dispatchTopic({ type: 'deleteTopic', id }, 'removeTopic');
    // A project page deletes with no agent or group open and refreshes its own list.
    if (activeAgentId || activeGroupId) await refreshTopic();
    // drop the deleted topic's message cache so it doesn't orphan in IndexedDB
    void get().evictConversationMessages((ctx) => ctx.topicId === id);

    // switch back to default topic
    if (activeTopicId === id) switchTopic(null);
  };

  const removeUnstarredTopic = async (options?: RemoveUnstarredTopicOptions): Promise<void> => {
    const { refreshTopic, switchTopic } = get();
    const topics = topicSelectors.currentUnFavTopics(get());
    const currentUserId = userProfileSelectors.userId(useUserStore.getState());
    const topicIds = topics
      .filter((topic) => !options?.onlyOwn || (!!currentUserId && topic.userId === currentUserId))
      .map((topic) => topic.id);

    await topicService.batchRemoveTopics(topicIds);
    topicIds.forEach((id) =>
      get().internal_dispatchTopic({ type: 'deleteTopic', id }, 'removeUnstarredTopic'),
    );
    await refreshTopic();
    // drop the deleted topics' message caches
    const removed = new Set(topicIds);
    void get().evictConversationMessages((ctx) => !!ctx.topicId && removed.has(ctx.topicId));

    // Switch to default topic
    switchTopic(null);
  };

  const batchMoveTopicsToAgent = async (
    topicIds: string[],
    targetAgentId: string,
  ): Promise<void> => {
    if (topicIds.length === 0) return;

    const { activeTopicId, switchTopic, refreshTopic } = get();

    await topicService.batchMoveTopics(topicIds, targetAgentId);

    // Moved topics leave the current agent's list — drop them locally so the UI
    // updates immediately, then refetch to reconcile with the server.
    topicIds.forEach((id) =>
      get().internal_dispatchTopic({ type: 'deleteTopic', id }, 'batchMoveTopicsToAgent'),
    );
    await refreshTopic();
    // the moved topics' message cache is keyed by the old agent — drop it so the
    // next view under the target agent refetches instead of reading a stale key
    const moved = new Set(topicIds);
    void get().evictConversationMessages((ctx) => !!ctx.topicId && moved.has(ctx.topicId));

    // If the active topic was moved away, fall back to the default topic.
    if (activeTopicId && topicIds.includes(activeTopicId)) switchTopic(null);
  };

  return {
    removeSessionTopics,
    removeGroupTopics,
    removeAllTopics,
    removeTopic,
    removeUnstarredTopic,
    batchMoveTopicsToAgent,
  };
};
