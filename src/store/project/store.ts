import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import { refreshChannelListIfEnabled } from '@/business/client/channel/storeHooks';
import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import {
  arrayEntity,
  createReplicaSlice,
  createReplicaState,
  linkReplicaEntity,
  recordLens,
  type ReplicaState,
  type ReplicaSyncResult,
  singleEntity,
} from '@/libs/replica';
import { SYNC_DEDUPE_MS } from '@/libs/swr/dedupe';
import {
  type ProjectAgentBindingPatch,
  type ProjectKnowledgeBaseBindingPatch,
  projectService,
} from '@/services/project';
import { projectReviewService } from '@/services/projectReview';
import { createDevtools } from '@/store/middleware/createDevtools';
import { expose } from '@/store/middleware/expose';
import { useProjectDirectoryStore } from '@/store/projectWorkingDirectory';

import {
  PROJECT_LIST_KEY,
  type ProjectDetail,
  projectDetailResource,
  type ProjectListItem,
  projectListResource,
  type ProjectOverview,
  type ProjectOverviewMap,
  projectOverviewResource,
} from './projection';

export type { ProjectDetail, ProjectListItem, ProjectOverview } from './projection';

export interface ProjectStoreState {
  /** Project pages by route param (id or slug). */
  projectDetailMap: Record<string, ProjectDetail>;
  /** Replica bookkeeping for `projectDetailMap`. */
  projectDetailReplica: ReplicaState<ProjectDetail>;
  /** `projectListMap.all`: every project of the active scope. */
  projectListMap: Record<string, ProjectListItem[]>;
  /** Replica bookkeeping for `projectListMap`. */
  projectListReplica: ReplicaState<ProjectListItem[]>;
  /** `projectOverviewMap.all`: folder-card content of every project, by project id. */
  projectOverviewMap: Record<string, ProjectOverviewMap>;
  /** Replica bookkeeping for `projectOverviewMap`. */
  projectOverviewReplica: ReplicaState<ProjectOverviewMap>;
}

interface ProjectStore extends ProjectStoreState {
  /** Invite agents; one refetch after the batch so every loaded page shows them. */
  addProjectAgents: (projectId: string, agentIds: string[]) => Promise<void>;
  addProjectKnowledgeBases: (projectId: string, knowledgeBaseIds: string[]) => Promise<void>;
  createProject: (input: {
    avatar?: string;
    coordinatorAgentId?: string;
    /** Reserved id of the dedicated main agent; see `reserveProjectIds`. */
    dedicatedAgentId?: string;
    /** Reserved project id; see `reserveProjectIds`. */
    id?: string;
    identifier?: string;
    name: string;
    /** More repositories the project's environment checks out beside `repository`. */
    additionalRepositories?: { defaultBranch?: string; url: string }[];
    /** GitHub repository to attach as the project's environment, in the same write. */
    repository?: { defaultBranch?: string; name: string; url: string };
    slug?: string;
  }) => Promise<ProjectListItem>;
  deleteProject: (id: string) => Promise<void>;
  /**
   * Drop a project at a new place in the shared manual order. `ids` is the list
   * as the user now sees it; the list moves at once and the write is queued
   * behind earlier moves so they land in drop order.
   */
  moveProject: (id: string, ids: string[]) => Promise<void>;
  refreshProjectList: () => Promise<void>;
  removeProjectAgent: (projectId: string, agentId: string) => Promise<void>;
  removeProjectKnowledgeBase: (projectId: string, knowledgeBaseId: string) => Promise<void>;
  /** Make another agent the main agent; a dedicated coordinator hands over its history and goes. */
  replaceProjectCoordinator: (projectId: string, agentId: string) => Promise<void>;
  /** Hand a workspace project to another active member; every loaded page shows the new creator. */
  transferProject: (projectId: string, userId: string) => Promise<void>;
  updateProject: (
    id: string,
    input: Parameters<typeof projectService.update>[1],
  ) => Promise<ProjectListItem>;
  updateProjectAgent: (
    projectId: string,
    agentId: string,
    patch: ProjectAgentBindingPatch,
  ) => Promise<void>;
  updateProjectKnowledgeBase: (
    projectId: string,
    knowledgeBaseId: string,
    patch: ProjectKnowledgeBaseBindingPatch,
  ) => Promise<void>;
  /** Fetch orchestration only; read the value with `useCurrentProjectDetail`. */
  useFetchProjectDetail: (idOrSlug?: string) => ReplicaSyncResult;
  /** Fetch orchestration only; read the rows with `useCurrentProjectList`. */
  useFetchProjectList: (enabled?: boolean) => ReplicaSyncResult;
  /** Fetch orchestration only; read a card's content with `useProjectOverview`. */
  useFetchProjectOverviews: (enabled?: boolean) => ReplicaSyncResult;
}

export const initialProjectState: ProjectStoreState = {
  projectDetailMap: {},
  projectDetailReplica: createReplicaState(),
  projectListMap: {},
  projectListReplica: createReplicaState(),
  projectOverviewMap: {},
  projectOverviewReplica: createReplicaState(),
};

const LIST_PARAMS = {} as Record<string, never>;

/**
 * Switching back to Home reveals `<Activity>` and re-runs mount effects.
 * Dedupe identical mounts within the low-frequency nav window so cached rows do
 * not refetch on every tab switch; mutations go through `revalidate`, which
 * bypasses SWR's deduping window.
 */
const PROJECT_LIST_DEDUPING_INTERVAL = SYNC_DEDUPE_MS.lowFrequencyNav;

const devtools = createDevtools('project');

/**
 * A favorited project keeps a title and icon snapshot in the sidebar. Renames
 * and logo changes come from Project Settings, where no favorites row is
 * mounted to refresh it, so every save pushes the new values.
 */
const syncProjectFavorite = (project: Pick<ProjectListItem, 'avatar' | 'id' | 'name'>): void => {
  // Loaded on demand: a static import would pull the home store, and through
  // it the chat store, into every chunk that touches projects.
  void import('@/store/home')
    .then(({ useHomeStore }) =>
      useHomeStore.getState().syncFavoriteSnapshot('project', project.id, {
        icon: project.avatar ?? null,
        title: project.name,
      }),
    )
    .catch((error) => console.error('[project] failed to sync the favorite snapshot', error));
};

export const useProjectStore = createWithEqualityFn<ProjectStore>()(
  devtools((set, get) => {
    const list = createReplicaSlice(projectListResource, {
      actionPrefix: 'project/list',
      entity: arrayEntity<ProjectListItem>((project) => project.id),
      fetcher: () => projectService.listAll(),
      get,
      merge: (response) => response.data,
      set,
      stateKey: 'projectListReplica',
      view: recordLens<ProjectStore, ProjectListItem[]>('projectListMap'),
    });
    const detail = createReplicaSlice(projectDetailResource, {
      actionPrefix: 'project/detail',
      entity: singleEntity<ProjectDetail, ProjectListItem>((project) => project.id, {
        get: (value) => value.project,
        set: (value, project) => ({ ...value, project }),
      }),
      fetcher: (idOrSlug) => projectService.detail(idOrSlug),
      get,
      merge: (response) => response.data,
      set,
      stateKey: 'projectDetailReplica',
      view: recordLens<ProjectStore, ProjectDetail>('projectDetailMap'),
    });
    const overviews = createReplicaSlice(projectOverviewResource, {
      actionPrefix: 'project/overview',
      fetcher: () => projectService.listOverviews(),
      get,
      merge: (response) =>
        Object.fromEntries(response.data.map((overview) => [overview.projectId, overview])),
      set,
      stateKey: 'projectOverviewReplica',
      view: recordLens<ProjectStore, ProjectOverviewMap>('projectOverviewMap'),
    });
    // The same project lives in the list and in every loaded project page.
    const projectEntity = linkReplicaEntity<ProjectListItem>([list, detail]);

    const refreshList = () => list.revalidate(PROJECT_LIST_KEY);
    let moveQueue: Promise<unknown> = Promise.resolve();
    let moveGeneration = 0;
    let reconciling: Promise<unknown> | undefined;
    let pendingMoves = 0;

    // A project page is keyed by its route param, so one project can sit under
    // both its id and its slug.
    const detailKeysOf = (projectId: string) =>
      Object.entries(get().projectDetailMap)
        .filter(([, value]) => value?.project.id === projectId)
        .map(([key]) => key);
    const refreshDetail = async (projectId: string) => {
      await Promise.all(detailKeysOf(projectId).map((key) => detail.fetch(key, { fresh: true })));
    };
    /** Patch every loaded page now; the refetch afterwards reconciles server-owned fields. */
    const patchDetail = (projectId: string, patch: (value: ProjectDetail) => ProjectDetail) => {
      for (const key of detailKeysOf(projectId)) {
        detail.update(key, (value) => (value ? patch(value) : value));
      }
    };
    const mutateAndRefresh = async (projectId: string, mutation: () => Promise<unknown>) => {
      try {
        await mutation();
      } finally {
        await refreshDetail(projectId);
      }
    };

    return {
      ...initialProjectState,
      addProjectAgents: async (projectId, agentIds) => {
        await mutateAndRefresh(projectId, () =>
          Promise.all(agentIds.map((agentId) => projectService.addAgent(projectId, agentId))),
        );
      },
      addProjectKnowledgeBases: async (projectId, knowledgeBaseIds) => {
        await mutateAndRefresh(projectId, () =>
          Promise.all(
            knowledgeBaseIds.map((knowledgeBaseId) =>
              projectService.addKnowledgeBase(projectId, knowledgeBaseId),
            ),
          ),
        );
      },
      createProject: async (input) => {
        const response = await projectService.create(input, getActiveWorkspaceId());
        const project = response.data;
        list.update(PROJECT_LIST_KEY, (items) =>
          items && !items.some((item) => item.id === project.id) ? [project, ...items] : items,
        );
        void refreshList();
        refreshChannelListIfEnabled();
        return project;
      },
      deleteProject: async (id) => {
        await projectService.delete(id);
        projectEntity.remove(id);
        void refreshList();
        // Its Channels stay, now standalone and named after it: show them in the home sidebar.
        refreshChannelListIfEnabled();
      },
      refreshProjectList: async () => {
        await refreshList();
      },
      transferProject: async (projectId, userId) => {
        await projectReviewService.transferProject(projectId, userId);
        await refreshDetail(projectId);
        void refreshList();
      },
      moveProject: (id, ids) => {
        // After a failed move the visible order is stale until the refetch
        // lands; a drop made in that window would be computed against it, so
        // ignore it — the list snaps back to the server order.
        if (reconciling) return reconciling.then(() => undefined);

        const index = ids.indexOf(id);
        const anchor =
          index < ids.length - 1 ? { beforeId: ids[index + 1] } : { afterId: ids[index - 1] };
        // Only the positions change: the list itself is shared with pages that
        // show it in their own order, and the sidebar sorts by `sortOrder`.
        const position = new Map(ids.map((itemId, i) => [itemId, i]));
        list.update(PROJECT_LIST_KEY, (items) =>
          items?.map((item) =>
            position.has(item.id) ? { ...item, sortOrder: position.get(item.id)! } : item,
          ),
        );
        pendingMoves += 1;

        // Moves are computed against the order the user sees, which assumes
        // every earlier move landed. Once one fails, the queued ones are stale:
        // drop them, and hold the queue until the refetch shows the real order.
        const generation = moveGeneration;
        const write = moveQueue.then(() =>
          generation === moveGeneration ? projectService.move(id, anchor) : undefined,
        );
        moveQueue = write.then(
          () => {
            pendingMoves -= 1;
            // Once the queue is idle, read back the server order: a list
            // revalidation that raced this write, or another member's move, may
            // have left the local positions behind.
            if (pendingMoves === 0 && !reconciling) void refreshList();
          },
          () => {
            pendingMoves -= 1;
            moveGeneration += 1;
            reconciling ??= refreshList().finally(() => {
              reconciling = undefined;
            });
            return reconciling;
          },
        );
        return write.then(
          () => undefined,
          async (error) => {
            await moveQueue;
            throw error;
          },
        );
      },
      removeProjectAgent: async (projectId, agentId) => {
        patchDetail(projectId, (value) => ({
          ...value,
          agents: value.agents?.filter(({ agent }) => agent.id !== agentId) ?? value.agents,
        }));
        await mutateAndRefresh(projectId, () => projectService.removeAgent(projectId, agentId));
      },
      removeProjectKnowledgeBase: async (projectId, knowledgeBaseId) => {
        patchDetail(projectId, (value) => ({
          ...value,
          knowledgeBases:
            value.knowledgeBases?.filter(
              ({ knowledgeBase }) => knowledgeBase.id !== knowledgeBaseId,
            ) ?? value.knowledgeBases,
        }));
        await mutateAndRefresh(projectId, () =>
          projectService.removeKnowledgeBase(projectId, knowledgeBaseId),
        );
      },
      replaceProjectCoordinator: async (projectId, agentId) => {
        await mutateAndRefresh(projectId, () =>
          projectService.replaceCoordinator(projectId, agentId),
        );
        // The handed-over conversations now group under the new main agent.
        void useProjectDirectoryStore.getState().refreshProjectTopics(projectId);
        void refreshList();
      },
      updateProjectAgent: async (projectId, agentId, patch) => {
        patchDetail(projectId, (value) => ({
          ...value,
          agents:
            value.agents?.map((item) =>
              item.agent.id === agentId
                ? { ...item, binding: { ...item.binding, ...patch } }
                : item,
            ) ?? value.agents,
        }));
        await mutateAndRefresh(projectId, () =>
          projectService.updateAgent(projectId, agentId, patch),
        );
      },
      updateProjectKnowledgeBase: async (projectId, knowledgeBaseId, patch) => {
        patchDetail(projectId, (value) => ({
          ...value,
          knowledgeBases:
            value.knowledgeBases?.map((item) =>
              item.knowledgeBase.id === knowledgeBaseId
                ? { ...item, binding: { ...item.binding, ...patch } }
                : item,
            ) ?? value.knowledgeBases,
        }));
        await mutateAndRefresh(projectId, () =>
          projectService.updateKnowledgeBase(projectId, knowledgeBaseId, patch),
        );
      },
      updateProject: async (id, input) => {
        const response = await projectEntity.optimistic(
          id,
          (project) => ({ ...project, ...input }),
          () => projectService.update(id, input),
        );
        // Server-owned fields (updatedAt, slug normalisation) land in every copy.
        projectEntity.update(id, (project) => ({ ...project, ...response.data }));
        void refreshList();
        if ('name' in input || 'avatar' in input) syncProjectFavorite(response.data);
        return response.data;
      },
      useFetchProjectDetail: (idOrSlug) => detail.useSync(idOrSlug || null),
      useFetchProjectList: (enabled = true) =>
        list.useSync(LIST_PARAMS, { dedupingInterval: PROJECT_LIST_DEDUPING_INTERVAL, enabled }),
      useFetchProjectOverviews: (enabled = true) => overviews.useSync(LIST_PARAMS, { enabled }),
    };
  }),
  shallow,
);

expose('project', useProjectStore);

const EMPTY_PROJECTS: ProjectListItem[] = [];

export const useCurrentProjectList = () =>
  useProjectStore((state) => state.projectListMap[PROJECT_LIST_KEY] ?? EMPTY_PROJECTS);

/**
 * Every project of the active scope, or `undefined` until the list first loads
 * — for callers that must tell "not loaded" from "no projects".
 */
export const useLoadedProjectList = () =>
  useProjectStore((state): ProjectListItem[] | undefined => state.projectListMap[PROJECT_LIST_KEY]);

/** A project's folder-card content; `undefined` until loaded or when it has none. */
export const useProjectOverview = (projectId: string): ProjectOverview | undefined =>
  useProjectStore((state) => state.projectOverviewMap[PROJECT_LIST_KEY]?.[projectId]);

/** Whether the overview batch has arrived, so a card without a row really has no content. */
export const useProjectOverviewsLoaded = () =>
  useProjectStore((state) => state.projectOverviewMap[PROJECT_LIST_KEY] !== undefined);

/** One row of the cached project list; `undefined` when it is not (yet) in the list. */
export const projectListItemSelector =
  (id: string | null | undefined) =>
  (state: ProjectStoreState): ProjectListItem | undefined =>
    id ? state.projectListMap[PROJECT_LIST_KEY]?.find((project) => project.id === id) : undefined;

export const useCurrentProjectDetail = (idOrSlug?: string) =>
  useProjectStore((state) => (idOrSlug ? state.projectDetailMap[idOrSlug] : undefined));

/**
 * The project a route param (id or slug) points at: its loaded page, else its
 * row in the project list. The list is light and persisted, so a project page
 * can resolve the project without waiting for the much heavier detail request.
 */
export const projectByRefSelector =
  (idOrSlug?: string) =>
  (state: ProjectStoreState): ProjectListItem | undefined => {
    if (!idOrSlug) return undefined;
    const detail = state.projectDetailMap[idOrSlug];
    if (detail) return detail.project;

    // An exact id wins over a slug, as on the server (`findByReference`): one
    // project's slug may equal another's id.
    const list = state.projectListMap[PROJECT_LIST_KEY];
    return (
      list?.find((project) => project.id === idOrSlug) ??
      list?.find((project) => project.slug === idOrSlug)
    );
  };

export const useProjectByRef = (idOrSlug?: string) =>
  useProjectStore(projectByRefSelector(idOrSlug));

const PROJECT_ID_PREFIX = 'prj_';

/**
 * The project id behind a route param, for requests keyed by id (topics,
 * directories). `confirmed` is false while the id is only guessed from a
 * `prj_`-shaped param: a slug may take that shape too, so callers must not
 * treat an empty answer for a guessed id as final.
 */
export const useProjectIdByRef = (idOrSlug?: string) => {
  const project = useProjectByRef(idOrSlug);
  if (project) return { confirmed: true, id: project.id };
  if (idOrSlug?.startsWith(PROJECT_ID_PREFIX)) return { confirmed: false, id: idOrSlug };

  return { confirmed: false, id: undefined };
};
