import type { ChannelRunTopic, ChatTopic, GroupedTopic, TopicSortBy } from '@lobechat/types';

import { getTimeGroupId, getTopicSortTime, sortTimeGroups } from '@/utils/client/topic';

/** A sidebar row: one of the Agent's own topics, or a run it did in a Channel. */
export type SidebarTopicRow =
  { kind: 'channelRun'; topic: ChannelRunTopic } | { kind: 'topic'; topic: ChatTopic };

/** A topic group whose rows may include Channel runs, in time order. */
export interface SidebarTopicGroup extends GroupedTopic {
  /** Set when Channel runs fall in this group; the rows to render instead of `children`. */
  rows?: SidebarTopicRow[];
}

const FAVORITE_GROUP_ID = 'favorite';

const timeField = (sortBy: TopicSortBy) => (sortBy === 'createdAt' ? 'createdAt' : 'updatedAt');

const rowTime = (row: SidebarTopicRow, field: 'createdAt' | 'updatedAt'): number =>
  row.kind === 'topic' ? getTopicSortTime(row.topic, field) : new Date(row.topic[field]).getTime();

const byNewest = (field: 'createdAt' | 'updatedAt') => (a: SidebarTopicRow, b: SidebarTopicRow) =>
  rowTime(b, field) - rowTime(a, field);

/**
 * The flat list with the Agent's Channel runs placed by time among its own topics, on the same
 * field the list sorts by.
 */
export const mergeChannelRunTopicsIntoList = (
  topics: ChatTopic[],
  channelRunTopics: ChannelRunTopic[],
  sortBy: TopicSortBy,
): SidebarTopicRow[] => {
  const rows: SidebarTopicRow[] = topics.map((topic) => ({ kind: 'topic', topic }));
  if (channelRunTopics.length === 0) return rows;
  return [
    ...rows,
    ...channelRunTopics.map((topic): SidebarTopicRow => ({ kind: 'channelRun', topic })),
  ].sort(byNewest(timeField(sortBy)));
};

/**
 * Time groups with the Agent's Channel runs placed in the bucket of their time, among its own
 * topics; a bucket only Channel runs fall in is added in its place. Favorites stay on top, and
 * Channel runs never join them.
 */
export const mergeChannelRunTopicsIntoTimeGroups = (
  groups: GroupedTopic[],
  channelRunTopics: ChannelRunTopic[],
  sortBy: TopicSortBy,
): SidebarTopicGroup[] => {
  if (channelRunTopics.length === 0) return groups;

  const field = timeField(sortBy);
  const runsByGroup = new Map<string, ChannelRunTopic[]>();
  for (const topic of channelRunTopics) {
    const id = getTimeGroupId(new Date(topic[field]).getTime());
    const runs = runsByGroup.get(id);
    if (runs) runs.push(topic);
    else runsByGroup.set(id, [topic]);
  }

  const favorite = groups.filter((group) => group.id === FAVORITE_GROUP_ID);
  const timeGroups: SidebarTopicGroup[] = groups.filter((group) => group.id !== FAVORITE_GROUP_ID);
  for (const id of runsByGroup.keys()) {
    if (!timeGroups.some((group) => group.id === id)) timeGroups.push({ children: [], id });
  }

  const merged = timeGroups.map((group): SidebarTopicGroup => {
    const runs = runsByGroup.get(group.id);
    if (!runs) return group;
    return { ...group, rows: mergeChannelRunTopicsIntoList(group.children, runs, sortBy) };
  });

  return [...favorite, ...sortTimeGroups(merged)];
};
