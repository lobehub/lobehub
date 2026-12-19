import type { ChatTopic, RecentItem } from '@lobechat/types';

/** The server's topic row carries its owner; `ChatTopic` leaves those columns out. */
export type TopicOwnerRow = ChatTopic & { agentId?: string | null; groupId?: string | null };

export type TopicOwner = { agentId: string; kind: 'agent' } | { groupId: string; kind: 'group' };

/**
 * Who a `/topic/:topicId` page belongs to. The topic detail is the source of truth; a Recent row
 * (cached before the click) answers first so the conversation can start loading at once.
 */
export const resolveTopicOwner = (
  detail: TopicOwnerRow | undefined,
  recent: Pick<RecentItem, 'agentId' | 'routePath'> | undefined,
): TopicOwner | undefined => {
  if (detail?.groupId) return { groupId: detail.groupId, kind: 'group' };
  if (detail?.agentId) return { agentId: detail.agentId, kind: 'agent' };
  if (!recent) return;

  // `/group/:groupId/:topicId`
  const [root, groupId] = recent.routePath.split('/').filter(Boolean);
  if (root === 'group' && groupId) return { groupId, kind: 'group' };
  if (recent.agentId) return { agentId: recent.agentId, kind: 'agent' };
};
