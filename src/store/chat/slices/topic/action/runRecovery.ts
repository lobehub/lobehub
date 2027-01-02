import { topicService } from '@/services/topic';
import type { ChatStore } from '@/store/chat';
import { topicMapKey, type TopicMapScope } from '@/store/chat/utils/topicMapKey';
import { getHomeStoreState } from '@/store/home';
import type { ChatTopic } from '@/types/topic';
import { setNamespace } from '@/utils/storeDebug';

import type { PendingTopicStatusWrites } from '../pendingStatusWrites';
import { topicSelectors } from '../selectors';

const n = setNamespace('t');

const STALE_RUNNING_TOPIC_TIMEOUT = 2 * 60 * 60 * 1000;
const STALE_RUNNING_TOPIC_QUERY_PAGE_SIZE = 500;

type RunningTopicForWatchdog = Omit<ChatTopic, 'updatedAt'> & {
  agentId?: string | null;
  groupId?: string | null;
  updatedAt: Date | number | string;
};

type TopicPatchScope = {
  agentId?: string;
  groupId?: string;
  scope?: TopicMapScope;
};

export const createTopicRunRecovery = ({
  get,
  pendingTopicStatusWrites,
  updateTopicStatus,
}: {
  get: () => ChatStore;
  pendingTopicStatusWrites: PendingTopicStatusWrites;
  updateTopicStatus: ChatStore['updateTopicStatus'];
}) => {
  let staleRunningTopicCleanupInFlight = false;
  const getTopicUpdatedAt = (topic: RunningTopicForWatchdog): number | undefined => {
    const timestamp =
      typeof topic.updatedAt === 'number' ? topic.updatedAt : new Date(topic.updatedAt).getTime();

    return Number.isFinite(timestamp) ? timestamp : undefined;
  };

  const hasAliveOperationForTopic = (topicId: string): boolean => {
    const operations = Object.values(get().operations);

    return operations.some((operation) => {
      if (operation.status !== 'running') return false;
      if (operation.metadata.isAborting) return false;
      if (operation.abortController.signal.aborted) return false;

      return operation.context.topicId === topicId;
    });
  };

  const getStaleRunningTopicPatchScope = (topic: RunningTopicForWatchdog): TopicPatchScope => {
    const groupId = topic.groupId ?? undefined;

    // Group main topic rows are persisted with the supervisor agentId, but the
    // sidebar topic bucket is `group_${groupId}`. Patch that bucket explicitly
    // instead of falling into `group_agent_${groupId}_${agentId}`.
    if (groupId) return { groupId, scope: 'group' };

    return { agentId: topic.agentId ?? undefined };
  };

  const clearStaleRunningOperationMetadata = async (
    topic: RunningTopicForWatchdog,
    patchScope: TopicPatchScope,
  ): Promise<void> => {
    if (!topic.metadata?.runningOperation) return;

    const key = topicMapKey(patchScope);
    const currentTopic = get().topicDataMap[key]?.items.find((item) => item.id === topic.id);
    const metadata = currentTopic?.metadata ?? topic.metadata;

    await topicService.updateTopicMetadata(topic.id, { runningOperation: null });

    get().internal_dispatchTopic({
      ...patchScope,
      id: topic.id,
      type: 'updateTopic',
      value: { metadata: { ...metadata, runningOperation: null } },
    });
  };

  const cleanupStaleRunningTopics = async (): Promise<number> => {
    if (staleRunningTopicCleanupInFlight) return 0;

    staleRunningTopicCleanupInFlight = true;

    try {
      const runningTopics = (await topicService.queryTopics({
        pageSize: STALE_RUNNING_TOPIC_QUERY_PAGE_SIZE,
        statuses: ['running'],
      })) as RunningTopicForWatchdog[];

      const now = Date.now();
      const staleTopics = runningTopics.filter((topic) => {
        const updatedAt = getTopicUpdatedAt(topic);
        if (!updatedAt) return false;
        if (now - updatedAt <= STALE_RUNNING_TOPIC_TIMEOUT) return false;

        return !hasAliveOperationForTopic(topic.id);
      });

      const cleanedResults = await Promise.all(
        staleTopics.map(async (topic) => {
          try {
            const patchScope = getStaleRunningTopicPatchScope(topic);

            await clearStaleRunningOperationMetadata(topic, patchScope);

            await updateTopicStatus({
              ...patchScope,
              status: 'active',
              topicId: topic.id,
            });

            return true;
          } catch (err) {
            console.error('[cleanupStaleRunningTopics] retire stale topic failed:', err);
            return false;
          }
        }),
      );

      // Mirror sweep: a run the SERVER has already retired can still leave this
      // tab holding a `running` local op — its terminal frame never landed (a
      // lost socket, a hibernated DO buffer, or an intervention continuation
      // dispatched on a new operation). Such a topic is idle on the server, so it
      // never appears in the `statuses: ['running']` query above; derive the
      // candidates from the local op map instead. Fire-and-forget: the sidebar
      // should not wait on a per-topic server read.
      void get()
        .settleAllUnbackedTopicRuns()
        .catch((err) =>
          console.error('[cleanupStaleRunningTopics] unbacked local run sweep failed:', err),
        );

      const cleanedCount = cleanedResults.filter(Boolean).length;

      if (cleanedCount > 0) {
        void getHomeStoreState().refreshAgentList?.();
      }

      return cleanedCount;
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

    // A first send can wait for its device before it starts creating the checkout,
    // and a queued run-slot turn transitions through claim/runningOperation before
    // `finishWaitingRunSlot` clears `scheduledRun`. Fold those metadata updates in
    // immediately so the UI drops stale Cancel affordances and reconnects promptly.
    const stillScheduled = fresh.status === 'scheduled' && !!fresh.metadata?.scheduledRun;
    if (stillScheduled) {
      const pending = fresh.metadata?.scheduledRun;
      const previous = stored.metadata?.scheduledRun;
      const worktreeDeviceChanged =
        pending?.kind === 'worktree_start' &&
        previous?.kind === 'worktree_start' &&
        !!pending.waitingForDevice !== !!previous.waitingForDevice;
      const waitingSlotChanged =
        pending?.kind === 'waiting_run_slot' &&
        (!!pending.claim !== !!(previous?.kind === 'waiting_run_slot' && previous.claim) ||
          fresh.metadata?.runningOperation?.operationId !==
            stored.metadata?.runningOperation?.operationId);
      if (!worktreeDeviceChanged && !waitingSlotChanged) return false;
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
