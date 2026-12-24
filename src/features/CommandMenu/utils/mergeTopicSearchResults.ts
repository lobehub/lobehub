import type {
  FtsSearchMessageResult,
  FtsSearchTopicResult,
} from '@/database/repositories/ftsSearch';

import type { SearchSortMode } from './searchFilters';

export interface MergedTopicSearchResult {
  agent: FtsSearchTopicResult['agent'];
  agentId: string | null;
  groupId: string | null;
  id: string;
  matchedMessage?: FtsSearchMessageResult;
  matchedMessageCount: number;
  title: string;
  updatedAt: Date;
}

interface MergedEntry extends MergedTopicSearchResult {
  activityTime: number;
  matchedByTitle: boolean;
  messageIndex: number;
  topicIndex: number;
}

const toTime = (value: Date | string | number): number => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? 0 : date.getTime();
};

/**
 * Merges topic-title hits and message-body hits into one row per topic so
 * searching under the Topic chip finds both titled and body-only discussions.
 */
export const mergeTopicSearchResults = ({
  messages,
  sortMode,
  topics,
  untitledTopic,
}: {
  messages: FtsSearchMessageResult[];
  sortMode: SearchSortMode;
  topics: FtsSearchTopicResult[];
  untitledTopic: string;
}): MergedTopicSearchResult[] => {
  const byTopicId = new Map<string, MergedEntry>();

  topics.forEach((topic, topicIndex) => {
    const updatedAt = topic.updatedAt instanceof Date ? topic.updatedAt : new Date(topic.updatedAt);
    byTopicId.set(topic.id, {
      activityTime: toTime(updatedAt),
      agent: topic.agent,
      agentId: topic.agentId,
      groupId: topic.groupId,
      id: topic.id,
      matchedByTitle: true,
      matchedMessageCount: 0,
      messageIndex: Number.POSITIVE_INFINITY,
      title: topic.title || untitledTopic,
      topicIndex,
      updatedAt,
    });
  });

  messages.forEach((message, messageIndex) => {
    if (!message.topicId) return;

    const msgTime = toTime(message.createdAt);
    const existing = byTopicId.get(message.topicId);
    if (existing) {
      existing.matchedMessageCount += 1;
      const shouldReplaceMessage =
        !existing.matchedMessage ||
        (sortMode === 'recent' && msgTime > toTime(existing.matchedMessage.createdAt));
      if (shouldReplaceMessage) {
        existing.matchedMessage = message;
        existing.messageIndex = messageIndex;
      }
      existing.activityTime = Math.max(existing.activityTime, msgTime);
      return;
    }

    const updatedAt =
      message.createdAt instanceof Date ? message.createdAt : new Date(message.createdAt);
    byTopicId.set(message.topicId, {
      activityTime: msgTime,
      agent: null,
      agentId: message.agentId,
      groupId: message.groupId,
      id: message.topicId,
      matchedByTitle: false,
      matchedMessage: message,
      matchedMessageCount: 1,
      messageIndex,
      title: message.topicTitle || untitledTopic,
      topicIndex: Number.POSITIVE_INFINITY,
      updatedAt,
    });
  });

  const entries = [...byTopicId.values()];
  entries.sort((a, b) => {
    if (sortMode === 'recent') {
      if (b.activityTime !== a.activityTime) return b.activityTime - a.activityTime;
      if (a.matchedByTitle !== b.matchedByTitle) return a.matchedByTitle ? -1 : 1;
      const orderA = a.matchedByTitle ? a.topicIndex : a.messageIndex;
      const orderB = b.matchedByTitle ? b.topicIndex : b.messageIndex;
      return orderA - orderB;
    }

    if (a.matchedByTitle !== b.matchedByTitle) return a.matchedByTitle ? -1 : 1;
    if (a.matchedByTitle) return a.topicIndex - b.topicIndex;
    return a.messageIndex - b.messageIndex;
  });

  return entries.map(
    ({ agent, agentId, groupId, id, matchedMessage, matchedMessageCount, title, updatedAt }) => ({
      agent,
      agentId,
      groupId,
      id,
      matchedMessage,
      matchedMessageCount,
      title,
      updatedAt,
    }),
  );
};
