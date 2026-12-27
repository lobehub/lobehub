import { TOPIC_AGENT_QUERY } from '@lobechat/const';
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
  /** The `?agent=` a Home send opened the page with; the last resort. */
  agentHint?: string | null,
): TopicOwner | undefined => {
  if (detail?.groupId) return { groupId: detail.groupId, kind: 'group' };
  if (detail?.agentId) return { agentId: detail.agentId, kind: 'agent' };
  if (!recent) return agentHint ? { agentId: agentHint, kind: 'agent' } : undefined;

  // `/group/:groupId/:topicId`
  const [root, groupId] = recent.routePath.split('/').filter(Boolean);
  if (root === 'group' && groupId) return { groupId, kind: 'group' };
  if (recent.agentId) return { agentId: recent.agentId, kind: 'agent' };
  if (agentHint) return { agentId: agentHint, kind: 'agent' };
};

/**
 * The `?agent=` of a standalone topic page (`/topic` or `/topic/:topicId`, optionally
 * workspace-prefixed), or null for any other path: project drafts use the same query name. Callers
 * still gate on the route params, which tell an agent or group route apart.
 */
export const getStandaloneTopicAgentHint = (pathname: string, search: string): string | null => {
  const segments = pathname.split('/').filter(Boolean);
  const topicIndex = segments.at(-1) === 'topic' ? segments.length - 1 : segments.length - 2;
  // Root segment, or right after the workspace slug: a project draft
  // (`/project/:id/topic?agent=`) also ends in `topic` but sits deeper.
  if (segments[topicIndex] !== 'topic' || topicIndex > 1) return null;

  return new URLSearchParams(search).get(TOPIC_AGENT_QUERY) || null;
};
