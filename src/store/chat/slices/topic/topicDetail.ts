import isEqual from 'fast-deep-equal';

import { topicUsesGo } from '@/helpers/agentHarness';
import {
  liveRefreshInterval,
  RUN_LIVE_REFRESH_MS,
  useRealtimeStatus,
  useRealtimeTopic,
} from '@/libs/realtime';
import {
  createReplicaSlice,
  recordLens,
  type ReplicaSyncResult,
  singleEntity,
} from '@/libs/replica';
import { invalidateMessageListClientState } from '@/services/message/cache';
import { topicService } from '@/services/topic';
import type { ChatStore } from '@/store/chat';
import type { StoreSetter } from '@/store/types';
import type { ChatTopic } from '@/types/topic';
import { setNamespace } from '@/utils/storeDebug';

import { INPUT_LOADING_OPERATION_TYPES } from '../operation/types';
import { topicDetailResource, withoutCachedRun } from './projection';
import { topicSelectors } from './selectors';

const topicOperations = (state: ChatStore, topicId: string) =>
  Object.values(state.operations).filter(
    (op) => op.context.topicId === topicId && INPUT_LOADING_OPERATION_TYPES.includes(op.type),
  );

/** Background run discovery cadence; armed only while SCM can wake the topic. */
export const RUN_WATCH_INTERVAL = 15_000;

/** Include terminal bookkeeping: its stream still owns the conversation. */
export const hasLocalTopicRun = (state: ChatStore, topicId: string) =>
  topicOperations(state, topicId).some((op) => op.status === 'running');

/** Topic details also discover runs started by SCM, schedules, or another client. */
export const createTopicDetailSlice = ({
  get,
  set,
  onRunningOperation,
}: {
  get: () => ChatStore;
  onRunningOperation: (topic: ChatTopic) => void;
  set: StoreSetter<ChatStore>;
}) => {
  const snapshots = new WeakMap<ChatTopic, { operationIds: string; topic?: ChatTopic }>();
  const operationIds = (topicId: string) =>
    topicOperations(get(), topicId)
      .map((op) => op.id)
      .join(',');

  return createReplicaSlice(topicDetailResource, {
    actionPrefix: setNamespace('t')('topicDetail'),
    effects: {
      onApplied: (topic) => {
        if (!topic || hasLocalTopicRun(get(), topic.id)) return;
        const current = topicSelectors.getTopicById(topic.id)(get());
        if (topic.metadata?.runningOperation || current?.metadata?.runningOperation) {
          onRunningOperation(topic);
        }
      },
    },
    entity: singleEntity<ChatTopic>((topic) => topic.id),
    fetcher: async (topicId) => {
      const scope = topicDetailResource.scope.get();
      const snapshot = {
        operationIds: operationIds(topicId),
        topic: topicSelectors.getTopicById(topicId)(get()),
      };
      const topic = await topicService.getTopicDetail(topicId);
      if (topic) snapshots.set(topic, snapshot);
      else if (
        scope === topicDetailResource.scope.get() &&
        !get().creatingTopicIds.includes(topicId) &&
        topicUsesGo(topicSelectors.getTopicById(topicId)(get())) &&
        snapshot.operationIds === operationIds(topicId)
      ) {
        // The authoritative by-id read returns null for deletion and loss of
        // permission. Invalidate pending reads before dropping cached rows.
        const state = get();
        invalidateMessageListClientState((ctx) => ctx.topicId === topicId);
        state.internal_dispatchTopic({ type: 'deleteTopic', id: topicId }, 'topicAccessRevoked');
        void state.evictConversationMessages((ctx) => ctx.topicId === topicId);
        if (state.activeTopicId === topicId) {
          state.closeMessageDetail();
          state.closeToolUI();
          void state.switchTopic(null, { onlyIfActiveTopicIn: [topicId] });
        }
      }
      return topic;
    },
    get,
    // A missing row must not replace a newer local record or repopulate an evicted one.
    merge: (topic, confirmed) => (!topic || isEqual(topic, confirmed) ? undefined : topic),
    prepareHead: (topic, _current, topicId) => {
      const snapshot = topic && snapshots.get(topic);
      const current = topicSelectors.getTopicById(topicId)(get());
      // Local runs and explicit marker changes supersede this read, including
      // a stop that finished before it returned. List hydration and unrelated
      // topic edits can replace the row without invalidating its run state.
      if (
        snapshot &&
        ((!!snapshot.topic && !current) ||
          !isEqual(
            snapshot.topic?.metadata?.runningOperation,
            current?.metadata?.runningOperation,
          ) ||
          snapshot.operationIds !== operationIds(topicId))
      )
        return undefined;
      // Nothing was loaded when the read started: a row that appeared since is
      // the persisted copy (or another read) hydrating, not a local edit, so
      // the server's answer still wins. Dropping it left a reloaded page on
      // the stored row — a conversation moved to another runner kept showing
      // its old folder.
      if (snapshot && snapshot.topic && snapshot.topic !== current) {
        // Preserve newer local fields while still accepting the server's live
        // marker. The linked entity fans that marker into any loaded lists.
        if (current && topic?.metadata?.runningOperation) {
          return {
            ...current,
            metadata: { ...current.metadata, runningOperation: topic.metadata.runningOperation },
          };
        }
        return undefined;
      }
      return topic;
    },
    set,
    stateKey: 'topicDetailReplica',
    toPersisted: withoutCachedRun,
    view: recordLens<ChatStore, ChatTopic>('topicDetailMap'),
  });
};

/**
 * How a view discovers runs started elsewhere. `notices` listens on the user's gateway socket,
 * which already carries every run of theirs, so it costs no requests. `poll` also polls while
 * push is down, for topics that something is expected to wake.
 */
export type RunWatch = 'notices' | 'poll';

/** By-id detail sync, optionally following runs started elsewhere. */
export const useTopicDetailSync = (
  slice: ReturnType<typeof createTopicDetailSlice>,
  topicId: string | null | undefined,
  watch?: RunWatch,
): ReplicaSyncResult => {
  const realtime = useRealtimeStatus('operation');
  const sync = slice.useSync(topicId || null, {
    dedupingInterval: 1000,
    focusThrottleInterval: 5000,
    refreshInterval:
      watch === 'poll' ? liveRefreshInterval(realtime, RUN_WATCH_INTERVAL, RUN_LIVE_REFRESH_MS) : 0,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
  });
  useRealtimeTopic(watch && topicId ? { kind: 'operation', topicId } : null, () =>
    sync.revalidate(),
  );
  return sync;
};
