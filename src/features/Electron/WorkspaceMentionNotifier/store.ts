import { REALTIME_USER_TOPICS } from '@lobechat/const';
import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import {
  createReplicaSlice,
  createReplicaState,
  defineReplica,
  recordLens,
  type ReplicaState,
} from '@/libs/replica';
import { useCacheScope } from '@/libs/swr/useCacheScope';
import { notificationService } from '@/services/notification';
import { createDevtools } from '@/store/middleware/createDevtools';

import { MAX_MENTION_BANNERS_PER_POLL, type MentionNotificationRow } from './mentionNotification';

export const MENTION_POLL_INTERVAL = 30_000;
/** Page size: comfortably above the per-poll banner cap so a burst is still diffed whole. */
const MENTION_PAGE_SIZE = MAX_MENTION_BANNERS_PER_POLL * 5;
const MENTION_DEDUPING_INTERVAL = MENTION_POLL_INTERVAL / 2;

const NOTIFICATIONS_TOPIC = { kind: 'user', topic: REALTIME_USER_TOPICS.notifications } as const;

interface MentionScopeParams {
  scope: string;
}

const unreadMentionsResource = defineReplica<MentionScopeParams, MentionNotificationRow[]>({
  key: ({ scope }) => scope,
  name: 'unreadMentions',
  storage: 'memory',
  version: 1,
});

export interface MentionNotifierState {
  unreadMentionsMap: Record<string, MentionNotificationRow[]>;
  unreadMentionsReplica: ReplicaState<MentionNotificationRow[]>;
}

const initialState: MentionNotifierState = {
  unreadMentionsMap: {},
  unreadMentionsReplica: createReplicaState(),
};

export const useMentionNotifierStore = createWithEqualityFn<MentionNotifierState>()(
  createDevtools('workspaceMentionNotifier')(() => initialState),
  shallow,
);

const unreadMentionsSlice = createReplicaSlice(unreadMentionsResource, {
  actionPrefix: 'unreadMentions',
  fetcher: () =>
    notificationService.list({ category: 'mention', isRead: false, limit: MENTION_PAGE_SIZE }),
  get: useMentionNotifierStore.getState,
  live: {
    fallbackMs: MENTION_POLL_INTERVAL,
    pauseWhenHidden: false,
    topics: [NOTIFICATIONS_TOPIC],
  },
  set: useMentionNotifierStore.setState,
  stateKey: 'unreadMentionsReplica',
  view: recordLens<MentionNotifierState, MentionNotificationRow[]>('unreadMentionsMap'),
});

export const unreadMentionsSelectors = {
  rows:
    (scope: string) =>
    (state: MentionNotifierState): MentionNotificationRow[] | undefined =>
      state.unreadMentionsMap[scope],
};

export const useUnreadMentions = (enabled: boolean) => {
  const scope = useCacheScope();
  unreadMentionsSlice.useSync(
    { scope },
    {
      dedupingInterval: MENTION_DEDUPING_INTERVAL,
      enabled,
    },
  );
  const rows = useMentionNotifierStore(unreadMentionsSelectors.rows(scope));

  return enabled ? rows : undefined;
};
