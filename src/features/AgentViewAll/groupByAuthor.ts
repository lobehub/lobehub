import { DEFAULT_USER_AVATAR_URL } from '@lobechat/const';
import type { SidebarAgentItem } from '@lobechat/types';

import type { AgentAuthor } from './buildAuthorMap';

export interface AuthorSection {
  avatar: string;
  items: SidebarAgentItem[];
  key: string;
  label: string;
}

export interface AuthorSections {
  /** Current members, plus one bucket for every author that can't be resolved. */
  current: AuthorSection[];
  /** Members who left the workspace, listed under one trailing group. */
  left: AuthorSection[];
}

/**
 * Bucket the (already filtered and sorted) page items by author. Sections read
 * alphabetically; members who left are kept apart so they never sit between
 * current ones.
 */
export const groupItemsByAuthor = (
  items: SidebarAgentItem[],
  authorByUserId: Map<string, AgentAuthor>,
  unknownAuthorLabel: string,
): AuthorSections => {
  const buckets = new Map<string, SidebarAgentItem[]>();
  for (const item of items) {
    // Every author we can't resolve shares one bucket, not one per user id.
    const key = item.userId && authorByUserId.has(item.userId) ? item.userId : '';
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item);
    else buckets.set(key, [item]);
  }

  const current: AuthorSection[] = [];
  const left: AuthorSection[] = [];
  for (const [userId, bucketItems] of buckets) {
    const author = authorByUserId.get(userId);
    (author?.leftName ? left : current).push({
      // Same fallback as the row avatars — a member without a profile avatar
      // still gets the default one instead of a bare name.
      avatar: author?.avatar || DEFAULT_USER_AVATAR_URL,
      items: bucketItems,
      key: `author:${userId || 'unknown'}`,
      // The group already says these members left, so their names stay plain.
      label: author?.leftName || author?.name || unknownAuthorLabel,
    });
  }

  const byLabel = (a: AuthorSection, b: AuthorSection) => a.label.localeCompare(b.label);
  return { current: current.sort(byLabel), left: left.sort(byLabel) };
};
