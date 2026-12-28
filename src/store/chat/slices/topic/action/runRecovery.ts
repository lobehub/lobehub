import pMap from 'p-map';

import { getCacheScope } from '@/libs/swr/useCacheScope';
import { topicService } from '@/services/topic';
import type { ChatStore } from '@/store/chat';
import { getHomeStoreState } from '@/store/home';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import type { ChatTopic } from '@/types/topic';
import { setNamespace } from '@/utils/storeDebug';

import type { PendingTopicStatusWrites } from '../pendingStatusWrites';
import { RunRecoveryProbes } from '../runRecoveryProbes';
import { topicSelectors } from '../selectors';

const n = setNamespace('t');

const STALE_RUNNING_TOPIC_QUERY_PAGE_SIZE = 500;

export const createTopicRunRecovery = ({
  get,
  pendingTopicStatusWrites,
  updateLocalTopic,
}: {
  get: () => ChatStore;
  pendingTopicStatusWrites: PendingTopicStatusWrites;
  updateLocalTopic: (id: string, update: (topic: ChatTopic) => ChatTopic) => void;
}) => {
  let staleRunningTopicCleanupInFlight = false;
  const recoveryProbes = new RunRecoveryProbes();

  const hasAliveOperationForTopic = (topicId: string): boolean => {
    const operations = Object.values(get().operations);

    return operations.some((operation) => {
      if (operation.status !== 'running') return false;
      if (operation.metadata.isAborting) return false;
      if (operation.abortController.signal.aborted) return false;

      return operation.context.topicId === topicId;
    });
  };

  const cleanupStaleRunningTopics = async (options?: { loadedOnly?: boolean }): Promise<number> => {
    if (staleRunningTopicCleanupInFlight) return 0;
    staleRunningTopicCleanupInFlight = true;

    try {
      const scope = getCacheScope();
      // Only expanding the sidebar needs a global scan.
      const rows = options?.loadedOnly
        ? []
        : await topicService.queryTopics({
            pageSize: STALE_RUNNING_TOPIC_QUERY_PAGE_SIZE,
            statuses: ['running'],
          });
      if (scope !== getCacheScope()) return 0;
      const loaded = topicSelectors.currentTopics(get());
      const userId = userProfileSelectors.userId(useUserStore.getState());
      const candidates = recoveryProbes.select(scope, rows, loaded, userId);
      const results = await pMap(
        candidates,
        async (topic) => {
          const { id } = topic;
          if (scope !== getCacheScope() || hasAliveOperationForTopic(id)) return false;
          const snapshot = topicSelectors.getTopicById(id)(get());
          try {
            const result = await topicService.recoverStaleRun(id);
            if (scope !== getCacheScope() || hasAliveOperationForTopic(id)) return false;
            if (!result) {
              recoveryProbes.defer(topic);
              return false;
            }
            // A new turn, a local pin or a refetch can win while the server is
            // checking the old run. Never issue a second, unconditional write.
            if (snapshot !== topicSelectors.getTopicById(id)(get())) return false;
            if (!pendingTopicStatusWrites.settle(id, 'running')) return false;
            updateLocalTopic(id, (topic) => {
              if (topic.status !== 'running') return topic;
              const { clientRun: _lease, ...metadata } = topic.metadata ?? {};
              return {
                ...topic,
                metadata: { ...metadata, runningOperation: null },
                runStartedAt: null,
                status: result.status,
              };
            });
            return result.recovered;
          } catch (error) {
            console.error('[cleanupStaleRunningTopics] recovery failed:', error);
            return false;
          }
        },
        { concurrency: 4 },
      );

      const cleaned = results.filter(Boolean).length;
      if (cleaned > 0) void getHomeStoreState().refreshAgentList?.();
      return cleaned + (await get().settleAllUnbackedTopicRuns());
    } catch (err) {
      console.error('[cleanupStaleRunningTopics] failed:', err);
      return 0;
    } finally {
      staleRunningTopicCleanupInFlight = false;
    }
  };

  /**
   * Fold scheduled work's server-side transition into the topic map. The watcher
   * calls this on entry and while the schedule is due. A dispatch also refreshes
   * the transcript so gateway reconnect can anchor to the new assistant row.
   */
  const syncScheduledTopicRun = async (topicId: string): Promise<boolean> => {
    const stored = topicSelectors.getTopicById(topicId)(get());
    // Only a topic the store believes is parked needs syncing; anything else
    // already has a live update path (or isn't loaded in the active bucket).
    if (stored?.status !== 'scheduled') return false;

    const fetched = await topicService.getTopicDetail(topicId);
    if (!fetched) return false;

    // Same funnel every other server-sourced row goes through. It matters most
    // here: `updateTopicStatus` dispatches `scheduled` optimistically and
    // persists afterwards, and that dispatch is what arms this watch — so this
    // fetch routinely overtakes the write and answers with the PRE-schedule row.
    // Unreconciled, folding it in would revert the schedule the user just made
    // (the button reading as a no-op until pressed a second time). The pin is
    // dropped when the persist fails, so a write that never reached the DB
    // still reverts here.
    const fresh = pendingTopicStatusWrites.apply(fetched, 'server');
    if (fresh.status !== fetched.status) return false;

    // A first send can wait for its device before it starts creating the checkout.
    const stillScheduled = fresh.status === 'scheduled' && !!fresh.metadata?.scheduledRun;
    if (stillScheduled) {
      const pending = fresh.metadata?.scheduledRun;
      const previous = stored.metadata?.scheduledRun;
      if (
        pending?.kind !== 'worktree_start' ||
        previous?.kind !== 'worktree_start' ||
        !!pending.waitingForDevice === !!previous.waitingForDevice
      )
        return false;
    }

    // Re-check after the await: a topic/agent switch mid-flight means the
    // active bucket no longer holds this row — don't patch a foreign bucket.
    if (topicSelectors.getTopicById(topicId)(get())?.status !== 'scheduled') return false;

    get().internal_dispatchTopic(
      {
        id: topicId,
        type: 'updateTopic',
        value: { metadata: fresh.metadata, status: fresh.status },
      },
      n('syncScheduledTopicRun'),
    );

    // The dispatcher also rewrote messages before handing off (cleared/deleted
    // the failed step, created the continuation's placeholder), so the list
    // must be refetched before the gateway reconnect anchors on it.
    if (!stillScheduled) await get().refreshMessages();

    return true;
  };

  return { cleanupStaleRunningTopics, syncScheduledTopicRun };
};
