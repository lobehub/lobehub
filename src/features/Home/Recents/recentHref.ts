import { TOPIC_URL } from '@lobechat/const';
import type { RecentItem } from '@lobechat/types';

/**
 * Where a Recent row opens. An agent conversation opens at `/topic/:id`, beside the Home sidebar;
 * group chats and pages keep their own route (and sidebar).
 */
export const getRecentHref = (item: Pick<RecentItem, 'id' | 'routePath' | 'type'>): string =>
  item.type === 'topic' && item.routePath.startsWith('/agent/')
    ? TOPIC_URL(item.id)
    : item.routePath;

/** The topic a `/topic/:id` path (already stripped of its workspace slug) shows. */
export const getRouteTopicId = (path: string): string | undefined => {
  const [root, topicId, rest] = path.split('/').filter(Boolean);
  return root === 'topic' && topicId && !rest ? topicId : undefined;
};

/** `/topic`: a new conversation, before its first send has a topic. */
export const isTopicDraftRoute = (path: string): boolean => {
  const [root, ...rest] = path.split('/').filter(Boolean);
  return root === 'topic' && rest.length === 0;
};
