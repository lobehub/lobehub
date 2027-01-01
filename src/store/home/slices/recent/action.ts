import { AGENT_CHAT_TOPIC_URL, TOPIC_DRAFT_URL } from '@lobechat/const';
import type { RecentItem, ResourceCreatorFilter } from '@lobechat/types';
import { generateEntityId } from '@lobechat/utils';
import { t } from 'i18next';

import {
  createReplicaSlice,
  linkReplicaEntity,
  recordLens,
  type ReplicaEntityAdapter,
  type ReplicaSyncResult,
  revalidateReplica,
} from '@/libs/replica';
import { SYNC_DEDUPE_MS } from '@/libs/swr/dedupe';
import { documentService } from '@/services/document';
import { fileService } from '@/services/file';
import { recentService } from '@/services/recent';
import { taskService } from '@/services/task';
import { topicService } from '@/services/topic';
import { topicListResource } from '@/store/chat/slices/topic/projection';
import type { HomeStore } from '@/store/home/store';
import {
  pageListResource,
  pageSectionListResource,
  pageSectionResource,
} from '@/store/page/projection';
import { taskGroupListResource, taskListResource } from '@/store/task/slices/list/projection';
import type { StoreSetter } from '@/store/types';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { toTitleText } from '@/utils/markdownToTxt';
import { setNamespace } from '@/utils/storeDebug';

import { type RecentEntityRef, toRecentEntityRef } from './initialState';
import {
  DOCS_HOME_LIMIT,
  docsHomeListResource,
  type DocsHomeRow,
  type DocsHomeTab,
  isSidebarRecentQueryKey,
  type RecentListParams,
  recentListResource,
  type RecentRow,
  toDocsHomeRow,
} from './projection';

const n = setNamespace('recent');

/** Rows in the "all recents" drawer. */
export const ALL_RECENTS_LIMIT = 50;

/** Topics the Home chat-mode recents block fetches (the customize slider's max). */
export const HOME_TOPIC_RECENT_LIMIT = 15;

/** Rows the desktop tray menu fetches. */
export const TRAY_RECENT_LIMIT = 10;

/** The Home chat-mode recents block: the viewer's own topics, with previews. */
export const HOME_TOPIC_RECENTS_PARAMS = {
  limit: HOME_TOPIC_RECENT_LIMIT,
  types: 'topic',
  view: 'mine',
} as const satisfies RecentListParams;

/** The tray menu: the viewer's own recents of every type. */
export const TRAY_RECENTS_PARAMS = {
  limit: TRAY_RECENT_LIMIT,
  types: 'all',
  view: 'mine',
} as const satisfies RecentListParams;

/**
 * Several surfaces mount the same query (Home, the tray hook, the sidebar), so
 * identical mount requests within this window collapse into one. Manual,
 * post-write and active-topic refreshes still go through `revalidate`.
 */
const RECENT_SYNC_DEDUPE_MS = 10_000;

const fetchRecentList = ({ limit, types = 'sidebar', view }: RecentListParams) => {
  const mineOnly = view === undefined ? undefined : view === 'mine';
  const sharedOnly = view === undefined ? undefined : view === 'team';
  switch (types) {
    case 'all': {
      return recentService.getAll(limit, undefined, false, mineOnly, sharedOnly);
    }
    case 'topic': {
      return recentService.getAll(limit, ['topic'], true, mineOnly, sharedOnly);
    }
    default: {
      return recentService.getAll(limit, 'sidebar', false, mineOnly, sharedOnly);
    }
  }
};

interface RenameRecentParams {
  id: string;
  title: string;
  type: RecentItem['type'];
}

/** Recents mix entity types, so rows are addressed by `${type}:${id}`. */
const recentEntity: ReplicaEntityAdapter<RecentRow[], RecentRow> = {
  has: (items, ref) => items.some((item) => toRecentEntityRef(item) === ref),
  map: (items, ref, fn) => {
    let changed = false;
    const next: RecentRow[] = [];
    for (const item of items) {
      if (toRecentEntityRef(item) !== ref) {
        next.push(item);
        continue;
      }
      const mapped = fn(item);
      if (mapped !== item) changed = true;
      if (mapped) next.push(mapped);
    }
    return changed ? next : items;
  },
};

const withTitle = (item: RecentRow, title: string): RecentRow =>
  // A task rename carries the slug source with it, so the row's link is built
  // from the name the user just typed rather than the one the server still has.
  item.type === 'task' ? { ...item, slugTitle: title, title } : { ...item, title };

/** Put `row` first; a copy the server already listed wins over the local one. */
const withRowOnTop = (rows: RecentRow[], row: RecentRow): RecentRow[] => {
  const ref = toRecentEntityRef(row);
  const known = rows.find((item) => toRecentEntityRef(item) === ref);
  return [known ?? row, ...rows.filter((item) => item !== known)];
};

/** The Recent row of a conversation whose first message is on its way. */
export interface NewRecentTopic {
  /** The topic exists: the row becomes its own. */
  confirm: (topicId: string) => void;
  /** The send ended without a topic. Does nothing once confirmed. */
  discard: () => void;
}

type Setter = StoreSetter<HomeStore>;
export const createRecentSlice = (set: Setter, get: () => HomeStore, _api?: unknown) =>
  new RecentActionImpl(set, get, _api);

export class RecentActionImpl {
  readonly #get: () => HomeStore;
  readonly #set: Setter;
  /** Server writes per entity run in order; the newest optimistic title stays on top. */
  readonly #renameQueues = new Map<RecentEntityRef, Promise<unknown>>();
  readonly #docsHome;
  readonly #recentList;
  readonly #recents;

  constructor(set: Setter, get: () => HomeStore, _api?: unknown) {
    void _api;
    this.#get = get;
    this.#set = set;
    this.#recentList = createReplicaSlice(recentListResource, {
      actionPrefix: n('recentList'),
      entity: recentEntity,
      fetcher: fetchRecentList,
      get,
      set,
      stateKey: 'recentListReplica',
      view: recordLens<HomeStore, RecentRow[]>('recentListMap'),
    });
    this.#recents = linkReplicaEntity<RecentRow>([this.#recentList]);
    this.#docsHome = createReplicaSlice(docsHomeListResource, {
      actionPrefix: n('docsHome'),
      fetcher: async ({ tab, ...filter }) =>
        (await fileService.getDocsHomeItems(tab, DOCS_HOME_LIMIT, filter)).map(toDocsHomeRow),
      get,
      set,
      stateKey: 'docsHomeReplica',
      view: recordLens<HomeStore, DocsHomeRow[]>('docsHomeMap'),
    });
  }

  closeAllRecentsDrawer = (): void => {
    this.#set({ allRecentsDrawerOpen: false }, false, n('closeAllRecentsDrawer'));
  };

  openAllRecentsDrawer = (): void => {
    this.#set({ allRecentsDrawerOpen: true }, false, n('openAllRecentsDrawer'));
  };

  #persistRecentTitle = async ({ id, title, type }: RenameRecentParams): Promise<void> => {
    switch (type) {
      case 'document': {
        await documentService.updateDocument({ id, title });
        break;
      }
      case 'task': {
        await taskService.update(id, { name: title });
        break;
      }
      case 'topic': {
        await topicService.updateTopic(id, { title });
        break;
      }
    }
  };

  /** Revalidate every recents query of the active identity. */
  refreshRecents = async (): Promise<void> => {
    await this.#recentList.revalidate();
  };

  #sidebarQueryKeys = (): string[] =>
    Object.keys(this.#get().recentListMap).filter(isSidebarRecentQueryKey);

  #revalidateSidebar = async (): Promise<void> => {
    const keys = this.#sidebarQueryKeys();
    // A first load still in flight has no entry to name, and its answer may
    // predate the change: ask again for whatever is mounted.
    if (keys.length === 0) return this.refreshRecents();
    await Promise.all(keys.map((key) => this.#recentList.revalidate(key)));
  };

  /**
   * List a new conversation from the moment its first message is sent. The row
   * is an overlay: it survives a refetch that cannot know the topic yet, and it
   * is never persisted before the server created the topic.
   */
  startRecentTopic = ({
    agentId,
    message,
  }: {
    agentId: string;
    message: string;
  }): NewRecentTopic => {
    const draft: RecentRow = {
      agentId,
      creating: true,
      icon: 'topic',
      id: generateEntityId('topics'),
      routePath: TOPIC_DRAFT_URL(agentId),
      status: null,
      title: toTitleText(message).slice(0, 80) || t('defaultTitle', { ns: 'topic' }),
      type: 'topic',
      updatedAt: new Date(),
      userId: userProfileSelectors.userId(useUserStore.getState()),
    };
    const overlays = this.#sidebarQueryKeys().map((key) =>
      this.#recentList.beginOptimistic(key, (rows) => withRowOnTop(rows, draft)),
    );
    // Each overlay settles once; a second settle is ignored by the replica.
    return {
      confirm: (topicId) => {
        const { creating: _, ...row } = draft;
        const created: RecentRow = {
          ...row,
          id: topicId,
          routePath: AGENT_CHAT_TOPIC_URL(agentId, topicId),
        };
        for (const overlay of overlays) overlay.commit((rows) => withRowOnTop(rows, created));
      },
      discard: () => {
        for (const overlay of overlays) overlay.rollback();
      },
    };
  };

  /**
   * A message was just saved in this topic: move its row to the top, then let
   * the server answer for the rest (a topic the list does not hold yet, runs).
   */
  touchRecentTopic = async (topicId: string): Promise<void> => {
    const ref = toRecentEntityRef({ id: topicId, type: 'topic' });
    for (const key of this.#sidebarQueryKeys()) {
      this.#recentList.update(key, (rows) => {
        const row = rows?.find((item) => toRecentEntityRef(item) === ref);
        if (!rows || !row) return rows;
        return [{ ...row, updatedAt: new Date() }, ...rows.filter((item) => item !== row)];
      });
    }
    await this.#revalidateSidebar();
  };

  /** Mirror a title the topic already has on the server, e.g. a generated one. */
  syncRecentTopicTitle = async (topicId: string, title: string): Promise<void> => {
    this.#recents.update(toRecentEntityRef({ id: topicId, type: 'topic' }), (item) =>
      withTitle(item, title),
    );
    // Supersedes a refetch that read the row before the title was written.
    await this.#revalidateSidebar();
  };

  /**
   * Show a topic change made anywhere (a menu, the open conversation) in every
   * loaded recents query while `run` writes it, and roll back when that fails.
   */
  changeRecentTopic = <T>(
    id: string,
    change: Partial<Pick<RecentItem, 'favorite' | 'title'>> | 'remove',
    run: () => Promise<T>,
  ): Promise<T> =>
    this.#recents.optimistic(
      toRecentEntityRef({ id, type: 'topic' }),
      change === 'remove' ? 'remove' : (item) => ({ ...item, ...change }),
      run,
    );

  /** Revalidate domain lists that also render a recent item after rename or delete. */
  revalidateRecentTarget = async (type: RenameRecentParams['type']): Promise<void> => {
    switch (type) {
      case 'document': {
        await Promise.all([
          this.refreshDocsHome(),
          revalidateReplica(pageListResource),
          revalidateReplica(pageSectionResource),
          revalidateReplica(pageSectionListResource),
        ]);
        break;
      }
      case 'task': {
        await Promise.all([
          revalidateReplica(taskListResource),
          revalidateReplica(taskGroupListResource),
        ]);
        break;
      }
      case 'topic': {
        await revalidateReplica(topicListResource);
        break;
      }
    }
  };
  /**
   * Show the new title in every loaded recents query right away, write it to
   * the owning entity, and roll back on failure. Renames of one entity reach
   * the server in order.
   */
  renameRecent = async (params: RenameRecentParams): Promise<void> => {
    const ref = toRecentEntityRef(params);
    const previous = this.#renameQueues.get(ref) ?? Promise.resolve();
    const operation = this.#recents.optimistic(
      ref,
      (item) => withTitle(item, params.title),
      () => previous.catch(() => undefined).then(() => this.#persistRecentTitle(params)),
    );
    this.#renameQueues.set(ref, operation);
    try {
      await operation;
      void this.revalidateRecentTarget(params.type);
    } finally {
      if (this.#renameQueues.get(ref) === operation) this.#renameQueues.delete(ref);
    }
  };

  /** "All recents" drawer. Read the rows with `homeRecentSelectors.query`. */
  useFetchAllRecents = (open: boolean): ReplicaSyncResult =>
    this.#recentList.useSync({ limit: ALL_RECENTS_LIMIT }, { enabled: open });

  /**
   * Home chat-mode recent topics (the viewer's own, server-narrowed). Read them
   * with `homeRecentSelectors.query(createRecentQueryKey(...HOME_TOPIC_RECENTS_PARAMS))`.
   */
  useFetchHomeTopicRecents = (enabled: boolean): ReplicaSyncResult =>
    this.#recentList.useSync(HOME_TOPIC_RECENTS_PARAMS, {
      dedupingInterval: RECENT_SYNC_DEDUPE_MS,
      enabled,
      revalidateOnFocus: false,
    });

  /** Desktop tray recents; `revalidate` refetches them when active topics change. */
  useFetchTrayRecents = (enabled: boolean): ReplicaSyncResult =>
    this.#recentList.useSync(TRAY_RECENTS_PARAMS, {
      dedupingInterval: RECENT_SYNC_DEDUPE_MS,
      enabled,
    });

  /** Refetch every loaded Docs home tab, e.g. after a page or file was added. */
  refreshDocsHome = async (): Promise<void> => {
    await this.#docsHome.revalidate();
  };

  /** The Docs home list for one tab. Read it with `homeRecentSelectors.docsHome`. */
  useFetchDocsHome = (
    tab: DocsHomeTab,
    enabled: boolean = true,
    filter?: ResourceCreatorFilter,
  ): ReplicaSyncResult =>
    this.#docsHome.useSync(
      { ...filter, tab },
      { dedupingInterval: SYNC_DEDUPE_MS.lowFrequencyNav, enabled },
    );

  /**
   * Sidebar recents. Asks for `limit + 1` rows to know whether "view all" is
   * needed; read them with `homeRecentSelectors.query`.
   */
  useFetchRecents = (isLogin: boolean | undefined, limit: number = 10): ReplicaSyncResult =>
    this.#recentList.useSync(
      { limit: limit + 1 },
      { dedupingInterval: RECENT_SYNC_DEDUPE_MS, enabled: isLogin === true },
    );
}

export type RecentAction = Pick<RecentActionImpl, keyof RecentActionImpl>;
