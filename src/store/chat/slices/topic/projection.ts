import type { SendMessageServerParams } from '@lobechat/types';
import isEqual from 'fast-deep-equal';

import { wantsChannelTopics } from '@/const/topic';
import { definePagedReplica, defineReplica } from '@/libs/replica';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import type { ChatTopic, TopicQuerySortBy } from '@/types/topic';

import type { TopicData } from './initialState';
import { type ChatTopicDispatch, topicReducer } from './reducer';

export interface TopicListParams {
  agentId?: string;
  excludeStatuses?: string[];
  excludeTriggers?: string[];
  groupId?: string;
  includeTriggers?: string[];
  isInbox?: boolean;
  onlyMine?: boolean;
  pageSize: number;
  sortBy?: TopicQuerySortBy;
  withDetails?: boolean;
}

export interface TopicAgentViewParams {
  agentId: string;
  pageSize: number;
  withDetails?: boolean;
}

/** Sidebar page size when the caller does not name one. */
export const DEFAULT_TOPIC_PAGE_SIZE = 20;

/**
 * The one canonical shape of a sidebar list request.
 *
 * Shared by the rendering hook, the secondary panels and the pre-paint hydrate
 * (route loader). The persisted row is keyed by `key` + `query`, so a caller
 * that normalizes differently reads a row the sidebar never asks for — and the
 * hydrate silently becomes a no-op.
 */
export const normalizeTopicListParams = (
  input: Partial<TopicListParams>,
): TopicListParams | null => {
  const {
    agentId,
    excludeStatuses,
    excludeTriggers,
    groupId,
    includeTriggers,
    isInbox,
    onlyMine,
    pageSize,
    sortBy,
    withDetails,
  } = input;

  if (!agentId && !groupId) return null;

  return {
    agentId,
    excludeStatuses: excludeStatuses?.length ? excludeStatuses : undefined,
    excludeTriggers: excludeTriggers?.length ? excludeTriggers : undefined,
    groupId,
    includeTriggers: includeTriggers?.length ? includeTriggers : undefined,
    isInbox,
    onlyMine: onlyMine || undefined,
    pageSize: pageSize || DEFAULT_TOPIC_PAGE_SIZE,
    sortBy,
    withDetails: withDetails || undefined,
  };
};

// A stored operation may have finished while this tab was closed. Reconnect
// only from a fresh list or detail response, never from the first cached paint.
// A persisted null would look like an explicit stop if it hydrates mid-read.
export const withoutCachedRun = (topic: ChatTopic): ChatTopic => {
  if (topic.metadata?.runningOperation === undefined) return topic;
  const { runningOperation: _run, ...metadata } = topic.metadata;
  return { ...topic, metadata };
};

// The page-size expansion flag is transient UI state.
export const toPersistedTopicPage = ({ isExpandingPageSize: _expanding, ...data }: TopicData) => ({
  ...data,
  items: data.items.map(withoutCachedRun),
});

const topicPaging = {
  direction: 'forward',
  getId: (topic: ChatTopic) => topic.id,
  mode: 'offset',
  // A reload repaints what the first network page would show, never a stale tail.
  persist: { pages: 1 },
} as const;

/**
 * Sidebar topic list, one entry per container (`agent_<id>` / `group_<id>` …).
 * The view is `topicDataMap[containerKey]`, so every existing selector keeps
 * reading the same place. Filters are the query identity: a projection taken
 * under other filters never paints (e.g. completed topics after hiding them).
 */
export const topicListResource = definePagedReplica<TopicListParams, ChatTopic, number, TopicData>({
  key: ({ agentId, groupId }) => topicMapKey({ agentId, groupId }),
  name: 'topicList',
  paging: topicPaging,
  query: ({
    excludeStatuses,
    excludeTriggers,
    includeTriggers,
    isInbox,
    onlyMine,
    sortBy,
    withDetails,
  }) => ({
    excludeStatuses,
    excludeTriggers,
    // Omitted when unset so pages persisted before the source filter still match.
    ...(includeTriggers ? { includeTriggers } : {}),
    isInbox: Boolean(isInbox),
    // Omitted when off so pages persisted before the filter existed still match.
    onlyMine: onlyMine || undefined,
    sortBy,
    withDetails: Boolean(withDetails),
  }),
  storage: 'indexedDB',
  version: 3,
});

/** Query descriptors a fetched page stamps onto its `topicDataMap` bucket. */
export const topicListViewFields = ({
  excludeStatuses,
  excludeTriggers,
  includeTriggers,
  isInbox,
  onlyMine,
  sortBy,
  withDetails,
}: TopicListParams): Partial<TopicData> => ({
  excludeStatuses,
  excludeTriggers,
  includeTriggers,
  isInbox: Boolean(isInbox),
  onlyMine,
  sortBy,
  withDetails,
});

/**
 * The filter a loaded bucket was fetched with, for `sendMessageInServer` to
 * apply to the topic list it returns. Without it the server echoes an
 * unfiltered list that `internal_updateTopics` writes back over the filtered
 * sidebar — completed / cron / other members' topics reappear until the next
 * revalidation.
 */
export const topicListFilterOf = (
  data: TopicData | undefined,
): SendMessageServerParams['topicFilter'] => {
  if (!data) return undefined;
  const { excludeStatuses, excludeTriggers, includeTriggers, onlyMine } = data;
  if (!excludeStatuses?.length && !excludeTriggers?.length && !includeTriggers?.length && !onlyMine)
    return undefined;
  return {
    ...(excludeStatuses?.length ? { excludeStatuses } : {}),
    ...(excludeTriggers?.length ? { excludeTriggers } : {}),
    ...(wantsChannelTopics({ excludeTriggers, includeTriggers })
      ? { includeChannelTopics: true }
      : {}),
    ...(includeTriggers?.length ? { includeTriggers } : {}),
    ...(onlyMine ? { onlyMine } : {}),
  };
};

/**
 * Agent Topics management page (`/agent/:aid/topics`): a different shape of
 * the same entity — `withDetails` columns and a larger page — so it is its
 * own resource with its own view (`agentTopicsViewMap`) instead of a mirror.
 */
export const topicAgentViewResource = definePagedReplica<
  TopicAgentViewParams,
  ChatTopic,
  number,
  TopicData
>({
  key: ({ agentId }) => topicMapKey({ agentId }),
  name: 'topicAgentView',
  paging: topicPaging,
  query: ({ withDetails }) => ({ withDetails: Boolean(withDetails) }),
  storage: 'indexedDB',
  // Older pages include Channel execution topics in their rows and total.
  version: 2,
});

/** By-id topic detail cache (`topicDetailMap[topicId]`), for topics outside loaded lists. */
export const topicDetailResource = defineReplica<string, ChatTopic, ChatTopic | null>({
  key: (topicId) => topicId,
  name: 'topicDetail',
  storage: 'indexedDB',
  version: 2,
});

export type TopicShareVisibility = 'private' | 'link';

/** A topic's share record as the owner sees it (`topic.getShareInfo`). */
export interface TopicShareInfo {
  id: string;
  topicId: string;
  userId: string;
  visibility: TopicShareVisibility;
}

/**
 * The value of one share entry. A topic without a record is private — the
 * record is created on the first visibility change — so `share: null` is a
 * settled answer, distinct from "nothing loaded yet" (no entry).
 */
export interface TopicShareEntry {
  share: TopicShareInfo | null;
}

/**
 * The share record behind the topic Share popover, by topic id
 * (`topicShareMap[topicId]`). Only an existing record is persisted: "no record"
 * reads as private, and a stale copy of that could hide a link published from
 * another device, so a reload waits for the server instead.
 */
export const topicShareResource = defineReplica<string, TopicShareEntry>({
  key: (topicId) => topicId,
  name: 'topicShareInfo',
  persist: { maxEntries: 50 },
  storage: 'indexedDB',
  version: 1,
});

/** Apply a topic dispatch to one container bucket (counts and `hasMore` included). */
export const applyTopicDispatchToBucket = (
  bucket: TopicData | undefined,
  payload: ChatTopicDispatch,
): TopicData | undefined => {
  // Nothing to patch: an update/delete for an unloaded container must not
  // create an empty bucket (it would read as "loaded, no topics" and block
  // the persisted projection from hydrating).
  if (!bucket && payload.type !== 'addTopic') return bucket;

  const items = topicReducer(bucket?.items, payload);
  if (bucket && isEqual(items, bucket.items)) return bucket;

  const currentTotal = bucket?.total ?? bucket?.items?.length ?? 0;
  const total =
    payload.type === 'addTopic'
      ? currentTotal + 1
      : payload.type === 'deleteTopic'
        ? Math.max(items.length, currentTotal - 1)
        : currentTotal;

  return {
    ...bucket,
    currentPage: bucket?.currentPage ?? 0,
    hasMore: total > items.length,
    isInbox: bucket?.isInbox,
    items,
    pageSize: bucket?.pageSize as number,
    total,
  };
};
