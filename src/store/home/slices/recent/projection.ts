import type { RecentItem, ResourceCreatorAgent, ResourceCreatorFilter } from '@lobechat/types';

import { defineReplica } from '@/libs/replica';
import type { fileService } from '@/services/file';

/**
 * Which entity types a recents query asks for:
 * - `sidebar`: interactive chats (the home sidebar and the "all recents" drawer)
 * - `topic`: topics with their reply previews (the Home chat-mode recents block)
 * - `all`: every type, no previews (the desktop tray menu)
 */
export type RecentListTypes = 'all' | 'sidebar' | 'topic';

/**
 * Whose rows a recents query keeps. Workspace topics are shared, so `mine` is
 * narrowed on the server: client-filtering the top N of a team-wide feed could
 * starve out the viewer's own topics. `team` drops private agents / groups.
 */
export type RecentListView = 'mine' | 'team';

export interface RecentListParams {
  limit: number;
  /** Defaults to `sidebar`. */
  types?: RecentListTypes;
  /** Unset: no ownership filter. */
  view?: RecentListView;
}

/**
 * Include the feed in every key. The old `limit:N` sidebar snapshots contain
 * tasks and must not paint before the chats-and-pages response arrives.
 */
export const createRecentQueryKey = (
  limit: number,
  { types = 'sidebar', view }: Omit<RecentListParams, 'limit'> = {},
): string => `${types}/${view ?? 'any'}/limit:${limit}`;

/** Every query of the `sidebar` feed, whatever its limit and view. */
export const isSidebarRecentQueryKey = (queryKey: string): boolean =>
  queryKey.startsWith('sidebar/');

export interface RecentRow extends RecentItem {
  /**
   * Client only: the topic behind this row is still being created by its first
   * send, so `id` is a placeholder nothing can be renamed or deleted by.
   */
  creating?: boolean;
}

/**
 * Recent documents / tasks / topics, one entry per query: the sidebar asks for
 * `pageSize + 1` chats and pages, the drawer for 50, Home chat mode for its
 * own topics and the tray for every type. localStorage keeps their first frame
 * instant.
 */
export const recentListResource = defineReplica<RecentListParams, RecentRow[]>({
  key: ({ limit, types, view }) => createRecentQueryKey(limit, { types, view }),
  name: 'recentList',
  storage: 'localStorage',
  // v2: the sidebar feed dropped pages; v1 snapshots would paint them first.
  version: 2,
});

export type DocsHomeTab = 'mine' | 'recent' | 'shared';

export interface DocsHomeParams extends ResourceCreatorFilter {
  tab: DocsHomeTab;
}

/** A tab without a filter keeps the bare tab name as its key. */
export const createDocsHomeKey = ({ creatorAgentId, creatorUserId, tab }: DocsHomeParams): string =>
  [
    tab,
    creatorUserId && `user:${creatorUserId}`,
    creatorAgentId !== undefined && `agent:${creatorAgentId ?? 'none'}`,
  ]
    .filter(Boolean)
    .join('/');

/** Rows the Docs home list shows; it fetches one head page per tab. */
export const DOCS_HOME_LIMIT = 50;

/** One row of the Docs home list: a page or an uploaded file. */
export interface DocsHomeRow {
  createdAt: Date | string;
  /** The agent that made it on the owner's behalf; `null` when the owner did. */
  creatorAgent?: ResourceCreatorAgent | null;
  emoji?: string;
  fileType: string;
  id: string;
  kind: 'file' | 'page';
  /** Knowledge bases the row is filed into; empty for standalone rows. */
  knowledgeBaseIds: string[];
  name: string;
  owner?: { avatar?: string | null; id: string; name: string } | null;
  updatedAt: Date | string;
  userId?: string | null;
}

type DocsHomeItem = Awaited<ReturnType<typeof fileService.getDocsHomeItems>>[number];

/** Server row → list row. Slim on purpose: the list persists to localStorage. */
export const toDocsHomeRow = (item: DocsHomeItem): DocsHomeRow => {
  const emoji = (item.metadata as { emoji?: unknown } | null | undefined)?.emoji;
  const uploader = item.uploader;
  return {
    createdAt: item.createdAt,
    creatorAgent: item.creatorAgent ?? null,
    emoji: typeof emoji === 'string' ? emoji : undefined,
    fileType: item.fileType,
    id: item.id,
    knowledgeBaseIds: item.knowledgeBaseIds ?? [],
    kind: item.sourceType === 'document' ? 'page' : 'file',
    name: item.name,
    owner: uploader
      ? {
          avatar: uploader.avatar,
          id: uploader.id,
          name: uploader.fullName || uploader.username || uploader.id.slice(0, 8),
        }
      : null,
    updatedAt: item.updatedAt,
    userId: item.userId,
  };
};

/**
 * The Docs home list, one entry per tab and creator filter. localStorage keeps the first frame
 * instant; the cache scope already carries the workspace.
 */
export const docsHomeListResource = defineReplica<DocsHomeParams, DocsHomeRow[]>({
  key: createDocsHomeKey,
  name: 'docsHomeList',
  storage: 'localStorage',
  // v2: rows carry the agent that made them; v1 snapshots would credit the user.
  version: 2,
});
