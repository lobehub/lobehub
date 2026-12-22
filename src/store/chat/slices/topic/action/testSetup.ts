import type { LobeUser } from '@lobechat/types';
import { afterEach, beforeEach, vi } from 'vitest';

import { cacheScope, replicaKeys } from '@/libs/replica';
import { useAgentStore } from '@/store/agent';
import { useSessionStore } from '@/store/session';
import { useUserStore } from '@/store/user';
import type { ChatTopic } from '@/types/topic';

import { useChatStore } from '../../../store';
import { topicListResource } from '../projection';

export const topicState = (key: string, topics: ChatTopic[], total: number) => ({
  activeAgentId: 'test',
  topicDataMap: {
    [key]: {
      currentPage: 0,
      hasMore: false,
      items: topics,
      pageSize: 20,
      total,
    },
  },
});

export const topicPage = (topics: ChatTopic[], total: number) => ({
  items: topics,
  total,
  currentPage: 0,
  hasMore: false,
  pageSize: 20,
});

export const singleTopicPage = (topic: ChatTopic) => ({
  currentPage: 0,
  hasMore: false,
  items: [topic],
  pageSize: 20,
  total: 1,
});

// Revalidation is narrowed to the active identity scope.
export const topicListSyncKey = (containerKey: string, scope = cacheScope.get()) =>
  replicaKeys.sync(topicListResource.name, topicListResource.version, scope, containerKey, {
    pageSize: 20,
  });

export const setupTopicActions = () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useChatStore.setState(
      {
        activeAgentId: undefined,
        activeGroupId: undefined,
        activeTopicId: undefined,
        agentTopicsViewMap: {},
        queuedMessages: {},
        searchTopics: [],
        topicDataMap: {},
        topicDetailMap: {},
      },
      false,
    );
    useAgentStore.setState({ agentDocumentsMap: {} });
    useUserStore.setState({ user: { id: 'user-1' } as LobeUser });
    useSessionStore.setState(
      {
        activeId: 'inbox',
        defaultSessions: [],
        pinnedSessions: [],
        sessions: [],
      },
      false,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });
};
