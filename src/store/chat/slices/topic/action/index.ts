// Note: To make the code more logic and readable, we just disable the auto sort key eslint rule
// DON'T REMOVE THE FIRST LINE

import {
  type AgentHarness,
  type HeterogeneousReasoningEffort,
  type HeterogeneousSpeedMode,
  type UIChatMessage,
  type UpdateTopicMetadataInput,
} from '@lobechat/types';
import isEqual from 'fast-deep-equal';
import type { AiModelReasoningConfig } from 'model-bank';
import type { SWRResponse } from 'swr';
import useSWR from 'swr';

import {
  createReplicaSlice,
  linkReplicaEntity,
  recordLens,
  type ReplicaPageResult,
  type ReplicaSyncResult,
} from '@/libs/replica';
import { subscribeCacheScope } from '@/libs/replica/cacheScopeEvents';
import { mutate } from '@/libs/swr';
import { SYNC_DEDUPE_MS } from '@/libs/swr/dedupe';
import { cronKeys, topicKeys } from '@/libs/swr/keys';
import { getCacheScope } from '@/libs/swr/useCacheScope';
import type { TopicBatchDeleteScope } from '@/services/topic';
import { topicService } from '@/services/topic';
import type { ChatStore } from '@/store/chat';
import { topicMapKey, type TopicMapScope } from '@/store/chat/utils/topicMapKey';
import { useGlobalStore } from '@/store/global';
import { getHomeStoreState } from '@/store/home';
import type { StoreSetter } from '@/store/types';
import { type ChatTopic, type ChatTopicStatus, type CreateTopicParams } from '@/types/topic';
import { setNamespace } from '@/utils/storeDebug';

import { createChannelRunTopicsSlice } from '../channelRunTopics';
import { type PendingNewTopicDirectory, type TopicData } from '../initialState';
import { type PendingTopicStatusSource, PendingTopicStatusWrites } from '../pendingStatusWrites';
import {
  applyTopicDispatchToBucket,
  normalizeTopicListParams,
  toPersistedTopicPage,
  type TopicAgentViewParams,
  topicAgentViewResource,
  type TopicListParams,
  topicListResource,
  topicListViewFields,
} from '../projection';
import type { ChatTopicDispatch } from '../reducer';
import { topicSelectors } from '../selectors';
import { createTopicDetailSlice, type RunWatch, useTopicDetailSync } from '../topicDetail';
import { topicsToPrefetch } from '../unreadPrefetch';
import { createTopicCreationActions } from './creation';
import { persistTopicMetadata, stopTopicRounds, switchTopicEngine } from './metadata';
import { createTopicModelPins } from './modelPins';
import { createTopicRemovalActions, type RemoveUnstarredTopicOptions } from './removal';
import { createTopicRunRecovery } from './runRecovery';
import { createTopicSwitch, type SwitchTopicOptions } from './switchTopic';
import { createTopicTitleActions } from './titles';

const n = setNamespace('t');

/** One dedupe window for every mounted reader of an Agent's Channel run topics. */
const CHANNEL_RUN_TOPICS_DEDUPE_MS = 30_000;

/**
 * Entity patch shared by every topic resource: merge, and bump `updatedAt`
 * only on a real change (same reference otherwise, so nothing re-renders).
 */
const patchTopic =
  (value: Partial<ChatTopic>) =>
  (topic: ChatTopic): ChatTopic => {
    const merged = { ...topic, ...value };
    // TODO: updatedAt type needs to be changed to Date later
    return isEqual(topic, merged) ? topic : ({ ...merged, updatedAt: new Date() } as any);
  };

type CronTopicsGroupWithJobInfo = {
  cronJob: unknown;
  cronJobId: string;
  topics: ChatTopic[];
};

export type { RemoveUnstarredTopicOptions } from './removal';
export type { SwitchTopicOptions } from './switchTopic';

type Setter = StoreSetter<ChatStore>;

export const chatTopic = (set: Setter, get: () => ChatStore, _api?: unknown) =>
  new ChatTopicActionImpl(set, get, _api);

export class ChatTopicActionImpl {
  readonly #get: () => ChatStore;
  readonly #set: Setter;

  readonly #creation;
  readonly #titles;
  readonly #modelPins;
  readonly #recovery;
  readonly #switchTopic;
  readonly #removal;

  /**
   * Three local-first resources over the same entity, each owning ONE store
   * location (selectors keep reading those maps):
   * - `#topicList`: sidebar pages → `topicDataMap[containerKey]`
   * - `#topicAgentView`: management page (`withDetails`, larger pages) →
   *   `agentTopicsViewMap[containerKey]`
   * - `#topicDetail`: by-id fallback → `topicDetailMap[topicId]`
   * `#topicEntity` fans a topic-level change (patch / delete / optimistic
   * write) out to whichever of them currently hold that topic.
   */
  readonly #channelRunTopics;
  readonly #topicList;
  readonly #topicAgentView;
  readonly #topicDetail;
  readonly #topicEntity;

  constructor(set: Setter, get: () => ChatStore, _api?: unknown) {
    void _api;
    this.#set = set;
    this.#get = get;

    this.#creation = createTopicCreationActions({ get, set });
    this.#titles = createTopicTitleActions(get);
    this.#modelPins = createTopicModelPins({ get, set });
    this.#recovery = createTopicRunRecovery({
      get,
      pendingTopicStatusWrites: this.#pendingTopicStatusWrites,
      updateTopicStatus: (params) => this.updateTopicStatus(params),
    });
    this.#switchTopic = createTopicSwitch({ get, set });
    this.#removal = createTopicRemovalActions({
      get,
      removeTopicDetails: this.#removeTopicDetails,
    });

    // In-flight first-send rows: kept across refetches, never persisted.
    const isClientOnly = (topic: ChatTopic) => get().creatingTopicIds.includes(topic.id);
    this.#topicList = createReplicaSlice(topicListResource, {
      actionPrefix: n('topicList'),
      fetcher: this.#fetchTopicListPage,
      get,
      isClientOnly,
      set,
      stateKey: 'topicListReplica',
      toPersisted: toPersistedTopicPage,
      view: recordLens<ChatStore, TopicData>('topicDataMap'),
      viewFields: topicListViewFields,
    });
    this.#topicAgentView = createReplicaSlice(topicAgentViewResource, {
      actionPrefix: n('topicAgentView'),
      fetcher: this.#fetchAgentViewPage,
      get,
      isClientOnly,
      set,
      stateKey: 'agentTopicsViewReplica',
      toPersisted: toPersistedTopicPage,
      view: recordLens<ChatStore, TopicData>('agentTopicsViewMap'),
      viewFields: ({ withDetails }) => ({ withDetails }),
    });
    this.#topicDetail = createTopicDetailSlice({
      get,
      onRunningOperation: ({ id, metadata }) =>
        this.#topicEntity.update(id, (topic) => ({
          ...topic,
          metadata: { ...topic.metadata, runningOperation: metadata?.runningOperation ?? null },
        })),
      set,
    });
    this.#topicEntity = linkReplicaEntity<ChatTopic>([
      this.#topicList,
      this.#topicAgentView,
      this.#topicDetail,
    ]);
    this.#channelRunTopics = createChannelRunTopicsSlice({ get, set });
    subscribeCacheScope((scope) => this.#topicList.ensureScope(scope));
  }

  closeAllTopicsDrawer = (): void => {
    this.#set({ allTopicsDrawerOpen: false }, false, n('closeAllTopicsDrawer'));
  };

  openAllTopicsDrawer = (): void => {
    this.#set({ allTopicsDrawerOpen: true }, false, n('openAllTopicsDrawer'));
  };

  /**
   * Stage (or clear) the project working directory the next topic creation
   * binds to.
   *
   * `+` on a project group opens a blank conversation *without* creating a row;
   * this records which directory that blank conversation belongs to, and
   * `internal_createTopic` applies it when the first message creates the topic.
   * Without it the deferred row would be born with only a path — outside the
   * project list, the sidebar's project grouping and its execution routing.
   */
  setPendingNewTopicDirectory = (value?: PendingNewTopicDirectory): void => {
    // A project draft is another blank conversation: it starts on the agent's model.
    const model = value ? { pendingNewTopicModel: undefined } : {};
    this.#set({ pendingNewTopicDirectory: value, ...model });
  };

  setPendingNewTopicModel = (value?: ChatStore['pendingNewTopicModel']): void =>
    this.#set({ pendingNewTopicModel: value }, false, n('setPendingNewTopicModel'));

  openNewTopicOrSaveTopic = (): Promise<void> => this.#creation.openNewTopicOrSaveTopic();
  createTopic = (sessionId?: string): Promise<string | undefined> =>
    this.#creation.createTopic(sessionId);
  saveToTopic = (sessionId?: string): Promise<string | undefined> =>
    this.#creation.saveToTopic(sessionId);
  duplicateTopic = (id: string): Promise<void> => this.#creation.duplicateTopic(id);
  forkTopic = (messageId: string): Promise<string | undefined> =>
    this.#creation.forkTopic(messageId);
  importTopic = (data: string): Promise<string | undefined> => this.#creation.importTopic(data);
  internal_createTopic = (params: CreateTopicParams): Promise<string> =>
    this.#creation.internal_createTopic(params);

  summaryTopicTitle = (topicId: string, messages: UIChatMessage[]): Promise<void> =>
    this.#titles.summaryTopicTitle(topicId, messages);
  autoRenameTopicTitle = (id: string, topicAgentId?: string): Promise<void> =>
    this.#titles.autoRenameTopicTitle(id, topicAgentId);

  markTopicCompleted = async (id: string): Promise<void> => {
    await this.#get().internal_updateTopic(id, { completedAt: new Date(), status: 'completed' });
    // Like deleting it, archiving the topic the user is on opens a new one.
    if (this.#get().activeTopicId === id) this.#get().switchTopic(null);
  };

  unmarkTopicCompleted = async (id: string): Promise<void> => {
    await this.#get().internal_updateTopic(id, {
      completedAt: null,
      status: 'active',
    });
  };

  favoriteTopic = async (id: string, favorite: boolean): Promise<void> => {
    const { activeAgentId } = this.#get();
    await this.#get().internal_updateTopic(id, { favorite });

    if (!activeAgentId) return;

    await mutate(
      cronKeys.topicsWithJobInfo(activeAgentId),
      (groups?: CronTopicsGroupWithJobInfo[]) => {
        if (!Array.isArray(groups)) return groups;

        let updated = false;
        const next = groups.map((group) => {
          let groupUpdated = false;
          const topics = Array.isArray(group.topics)
            ? group.topics.map((topic) => {
                if (topic.id !== id) return topic;
                if (topic.favorite === favorite) return topic;
                groupUpdated = true;
                updated = true;
                return { ...topic, favorite };
              })
            : [];

          return groupUpdated ? { ...group, topics } : group;
        });

        return updated ? next : groups;
      },
      { revalidate: false },
    );
  };

  updateTopicMetadata = (id: string, metadata: UpdateTopicMetadataInput): Promise<void> =>
    persistTopicMetadata({ id, metadata }, this.#get);

  switchTopicEngine = (id: string, engine: AgentHarness) =>
    switchTopicEngine(id, engine, this.#get);

  stopTopicRounds = (id: string, operationIds: string[]) =>
    stopTopicRounds(id, operationIds, this.#get);

  updateTopicTitle = async (id: string, title: string): Promise<void> => {
    await this.#get().internal_updateTopic(id, { title });
  };

  updateTopicModel = (id: string, value: { model: string; provider: string }): Promise<void> =>
    this.#modelPins.updateTopicModel(id, value);
  internal_resolveTopicReasoningSnapshot = (params: {
    model: string;
    provider: string;
  }): Promise<AiModelReasoningConfig | undefined> =>
    this.#modelPins.internal_resolveTopicReasoningSnapshot(params);
  updateTopicReasoningConfig = (
    id: string,
    patch: AiModelReasoningConfig,
    base?: AiModelReasoningConfig,
  ): Promise<void> => this.#modelPins.updateTopicReasoningConfig(id, patch, base);
  updateTopicHeteroEffort = (id: string, effort: HeterogeneousReasoningEffort): Promise<void> =>
    this.#modelPins.updateTopicHeteroEffort(id, effort);
  updateTopicHeteroPin = (
    id: string,
    pin: {
      effort?: HeterogeneousReasoningEffort;
      model?: string;
      provider: string;
      speed?: HeterogeneousSpeedMode;
    },
  ): Promise<void> => this.#modelPins.updateTopicHeteroPin(id, pin);

  /** Optimistic status writes a refetch must not clobber — see {@link PendingTopicStatusWrites}. */
  #pendingTopicStatusWrites = new PendingTopicStatusWrites();

  #reconcileFetchedTopics = (
    items: ChatTopic[],
    currentItems: ChatTopic[] | undefined,
    source: PendingTopicStatusSource,
  ): ChatTopic[] => {
    let next = this.#pendingTopicStatusWrites.applyAll(items, source);

    // In-flight first-send optimistic rows are client-only, so any refetch
    // landing mid-send (e.g. the fire-and-forget refreshTopic after a previous
    // run's topic creation or terminal) would wipe them from the sidebar until
    // the server confirms the topic. Re-prepend the ones still in the bucket —
    // they only ever leave it via replaceTopicId (send resolved) or deleteTopic
    // (rollback), never via a fetch.
    //
    // Membership comes from `creatingTopicIds`, not from the id string: the
    // placeholder carries a real `tpc_…` id the server is asked to honour, so
    // it is indistinguishable from a persisted one — and a prefix test would
    // fail silently the next time the id format changes.
    const creatingTopicIds = this.#get().creatingTopicIds;
    if (currentItems && currentItems.length > 0 && creatingTopicIds.length > 0) {
      const optimisticRows = currentItems.filter((item) => creatingTopicIds.includes(item.id));
      if (optimisticRows.length > 0) {
        const fetchedIds = new Set(next.map((item) => item.id));
        const surviving = optimisticRows.filter((item) => !fetchedIds.has(item.id));
        if (surviving.length > 0) next = [...surviving, ...next];
      }
    }

    return next;
  };

  /**
   * Warm the message cache for topics whose status just flipped to `unread` in
   * a fetched topic list — i.e. runs that completed remotely / on another
   * device / while the app was closed. Their local message bucket typically
   * holds only the creation-time seed (the first user message), so without a
   * prefetch the first click renders that partial list until the switch-time
   * revalidation lands.
   *
   * Store-level on purpose: the sidebar item's own unread-prefetch effect only
   * fires while that item is MOUNTED, which misses collapsed groups and rows
   * outside the virtualized viewport. Locally-run topics don't need this path —
   * streaming already filled their bucket, and `prefetchMessages`' running
   * guard skips them while the terminal bookkeeping is still in flight.
   *
   * Capped so a boot after days offline doesn't fan out a request storm; the
   * uncapped remainder still self-heals on click via the switch revalidation.
   * `prefetchMessages` itself dedupes concurrent calls and skips
   * server-verified or running contexts, so repeated onData fires are cheap.
   */
  #prefetchUnreadTopicMessages = (
    fetchedTopics: ChatTopic[],
    previousItems: ChatTopic[] | undefined,
    context: { agentId?: string | null; groupId?: string | null },
  ): void => {
    // Message buckets for group scopes key on more than agentId/topicId; the
    // canonical message:list prefetch only represents plain agent topics.
    if (!context.agentId || context.groupId) return;

    for (const topic of topicsToPrefetch(fetchedTopics, previousItems)) {
      void this.#get().prefetchMessages({
        agentId: context.agentId,
        scope: 'main',
        topicId: topic.id,
      });
    }
  };

  /**
   * Persist the topic's status. Optimistically patches the in-memory map so the
   * sidebar reflects it at once; persistence is fire-and-forget so a network
   * blip never tears down the agent run that owns the write.
   *
   * Pass `agentId`/`groupId` when the call comes from an agent run, not the
   * active UI: otherwise a write after the user switched agents lands in the
   * wrong bucket. The DB write does not need a loaded bucket.
   */
  updateTopicStatus = async (params: {
    agentId?: string;
    /** Write even when the local row already reads `status`; the server's may differ. */
    force?: boolean;
    groupId?: string;
    /** Server id of the run writing this status; the server drops it once that run settled. */
    runOperationId?: string;
    scope?: TopicMapScope;
    status: ChatTopicStatus;
    topicId: string;
  }): Promise<void> => {
    const { agentId, force, groupId, runOperationId, scope, status, topicId } = params;
    const state = this.#get();
    const scopedAgentId = scope ? agentId : (agentId ?? state.activeAgentId);
    const scopedGroupId = scope ? groupId : (groupId ?? state.activeGroupId);
    const key = topicMapKey({ agentId: scopedAgentId, groupId: scopedGroupId, scope });
    const topic = state.topicDataMap[key]?.items?.find((t) => t.id === topicId);

    // Already at the target status — both the in-memory and DB writes are no-ops.
    if (!force && topic?.status === status) return;

    this.internal_pinTopicStatus(params);

    // "Archive" in the UI writes status:'completed'. Stamp `completedAt` on that
    // transition so bulk/stale archive records when the topic was completed,
    // matching the single-item `markTopicCompleted`. Other status transitions
    // (agent runs → running/active/unread/…) leave `completedAt` untouched.
    const patch: Partial<ChatTopic> =
      status === 'completed' ? { completedAt: new Date(), status } : { status };

    const persisted = runOperationId
      ? topicService.updateTopic(topicId, patch, { runOperationId })
      : topicService.updateTopic(topicId, patch);
    await persisted
      .then((updated) => {
        // When the server drops a `runOperationId`-guarded write (returns `[]`),
        // that run has already settled on the server: release our optimistic pin
        // (only if it still holds `status`, never clobbering a newer local settle)
        // so the next fetch restores the settled status instead of re-pinning.
        if (runOperationId && Array.isArray(updated) && updated.length === 0) {
          this.#pendingTopicStatusWrites.settle(topicId, status);
        }
      })
      .catch((err) => {
        console.error('[updateTopicStatus] persist failed:', err);
        // The DB never got the write — stop pinning it over fetched rows.
        this.#pendingTopicStatusWrites.drop(topicId);
      });
  };

  /**
   * Local-only half of {@link updateTopicStatus}: registers the optimistic
   * pending-write pin and dispatches the in-memory patch, without persisting
   * to the server.
   *
   * For completion paths that already have their own ownership-guarded
   * server write (e.g. the gateway transport's `settleRunningOperation`,
   * compared under a row lock by operation id) and only need to mirror the
   * outcome locally — calling `updateTopicStatus` there would add a second,
   * unguarded `topicService.updateTopic` write that could stomp a newer run's
   * status. Skipping the pin entirely instead (a bare `internal_dispatchTopic`)
   * is also wrong: a topic-list refetch racing in behind this write has no
   * signal that a fresher status just landed, and `#reconcileFetchedTopics`
   * would happily reapply the older pending write (e.g. the 'running' pin set
   * when the run started) right back over it, stranding the sidebar spinner
   * again until that pin expires.
   */
  internal_pinTopicStatus = (params: {
    agentId?: string;
    groupId?: string;
    scope?: TopicMapScope;
    status: ChatTopicStatus;
    topicId: string;
  }): void => {
    const { topicId, status, agentId, groupId, scope } = params;
    const state = this.#get();
    const scopedAgentId = scope ? agentId : (agentId ?? state.activeAgentId);
    const scopedGroupId = scope ? groupId : (groupId ?? state.activeGroupId);
    const key = topicMapKey({
      agentId: scopedAgentId,
      groupId: scopedGroupId,
      scope,
    });
    const topic = state.topicDataMap[key]?.items?.find((t) => t.id === topicId);

    if (topic?.status === status) return;

    const patch: Partial<ChatTopic> =
      status === 'completed' ? { completedAt: new Date(), status } : { status };

    this.#pendingTopicStatusWrites.pin(topicId, status);

    // Scope on the payload routes the write to the owning bucket inside
    // `internal_dispatchTopic`. A no-op if the bucket isn't loaded; the pin
    // above still ensures the status sticks across the next refetch.
    state.internal_dispatchTopic({
      type: 'updateTopic',
      id: topicId,
      value: patch,
      agentId,
      groupId,
      scope,
    });
  };

  /**
   * Local mirror of a server-confirmed `unread → active` clear (`markTopicRead`).
   * Unlike {@link internal_pinTopicStatus} it never pins: the clear's response
   * may already be stale when it lands (a run started meanwhile, here or on
   * another device), so a newer pending write wins and the next fetch stays
   * authoritative. Only loaded copies that are still unread follow — every one
   * of them, since the sidebar's unread dot reads all loaded buckets.
   *
   * `status` is the server's current status when the clear found the row
   * already moved on; it defaults to the `active` the clear itself wrote.
   */
  internal_settleTopicRead = (params: { status?: ChatTopicStatus; topicId: string }) => {
    const { status = 'active', topicId } = params;
    if (!this.#pendingTopicStatusWrites.settle(topicId, 'unread')) return;

    this.#topicEntity.update(topicId, (topic) =>
      topic.status === 'unread' ? { ...topic, status } : topic,
    );
  };

  cleanupStaleRunningTopics = (): Promise<number> => this.#recovery.cleanupStaleRunningTopics();
  syncScheduledTopicRun = (topicId: string): Promise<boolean> =>
    this.#recovery.syncScheduledTopicRun(topicId);

  /**
   * One sidebar page (`cursor` = page index, `undefined` = head). The head
   * page also drives the page-size-expansion flag and the unread prefetch.
   */
  #fetchTopicListPage = async (
    { agentId, groupId, pageSize, ...query }: TopicListParams,
    cursor?: number,
  ): Promise<ReplicaPageResult<ChatTopic, number>> => {
    const containerKey = topicMapKey({ agentId, groupId });
    const isHead = cursor === undefined;
    const currentData = this.#get().topicDataMap[containerKey];
    const lastPageSize = currentData?.pageSize;

    // Only treat as "expanding page size" when user actually increases pageSize,
    // not when SWR revalidates or when total items < pageSize.
    const isExpanding =
      isHead &&
      (currentData?.items?.length || 0) > 0 &&
      typeof lastPageSize === 'number' &&
      pageSize > lastPageSize;
    if (isExpanding)
      this.#get().internal_updateTopicData(containerKey, { isExpandingPageSize: true });

    try {
      const result = await topicService.getTopics({
        agentId,
        current: cursor ?? 0,
        groupId,
        pageSize,
        ...query,
      });
      const items = this.#pendingTopicStatusWrites.applyAll(result.items, 'server');
      if (isHead)
        this.#prefetchUnreadTopicMessages(items, this.#get().topicDataMap[containerKey]?.items, {
          agentId,
          groupId,
        });
      return { items, total: result.total };
    } finally {
      if (isExpanding)
        this.#get().internal_updateTopicData(containerKey, { isExpandingPageSize: false });
    }
  };

  #fetchAgentViewPage = async (
    { agentId, pageSize, withDetails }: TopicAgentViewParams,
    cursor?: number,
  ): Promise<ReplicaPageResult<ChatTopic, number>> => {
    const result = await topicService.getTopics({
      agentId,
      current: cursor ?? 0,
      pageSize,
      withDetails,
    });
    return {
      items: this.#pendingTopicStatusWrites.applyAll(result.items, 'server'),
      total: result.total,
    };
  };

  /**
   * Fetch orchestration for a container's topic list. Hydrates the persisted
   * projection, then revalidates; results land in `topicDataMap` — read them
   * through `topicSelectors`, never from this hook.
   */
  useFetchTopics = (enable: boolean, params: Partial<TopicListParams> = {}): ReplicaSyncResult =>
    this.#topicList.useSync(normalizeTopicListParams(params), {
      dedupingInterval: SYNC_DEDUPE_MS.activeWorkflow,
      enabled: enable,
    });

  /**
   * Seed the sidebar's persisted page for a session before its first paint.
   *
   * Called from the agent route loader, where the route's agent is known but the
   * stores still hold the previously active one. Best-effort by contract: a miss
   * (nothing persisted for this key + query) is not an error, and the caller
   * bounds the wait — everything else still flows through `useSync`.
   */
  preHydrateTopicList = async (params: Partial<TopicListParams>): Promise<boolean> => {
    const normalized = normalizeTopicListParams(params);
    if (!normalized) return false;

    const scope = getCacheScope();
    // The slot may still hold the previous identity's rows (a session that ended
    // before the identity round-trip landed); drop them before seeding this one.
    this.#topicList.ensureScope(scope);

    return this.#topicList.hydrate(normalized, scope);
  };

  /** By-id details and background run discovery. An absent id disables the read. */
  /**
   * Fetch orchestration only; the caller reads the list through `channelRunTopicsMap`. Mounted
   * sidebar readers (header toggle, list, grouped and flat content) share one dedupe window.
   */
  useFetchChannelRunTopics = (agentId: string | null): ReplicaSyncResult =>
    this.#channelRunTopics.useSync(agentId, { dedupingInterval: CHANNEL_RUN_TOPICS_DEDUPE_MS });

  useFetchTopicDetail = (topicId?: string | null, watch?: RunWatch): ReplicaSyncResult =>
    useTopicDetailSync(this.#topicDetail, topicId, watch);

  /**
   * Topic fetch dedicated to the Agent Topics management page. Its own
   * resource and view (`agentTopicsViewMap`) so the heavier `withDetails`
   * payload never collides with the sidebar's cheap fetch. Read the rows
   * through `topicSelectors.agentTopicsView*`, never from this hook.
   */
  useFetchAgentTopicsView = (
    enable: boolean,
    {
      agentId,
      pageSize,
      withDetails,
    }: {
      agentId?: string;
      pageSize?: number;
      withDetails?: boolean;
    } = {},
  ): ReplicaSyncResult =>
    this.#topicAgentView.useSync(
      agentId ? { agentId, pageSize: pageSize || 30, withDetails: withDetails || undefined } : null,
      { enabled: enable },
    );

  loadMoreAgentTopicsView = async (): Promise<void> => {
    const { activeAgentId } = this.#get();
    if (!activeAgentId) return;
    const key = topicMapKey({ agentId: activeAgentId });
    const currentData = this.#get().agentTopicsViewMap[key];
    await this.#topicAgentView.loadMore(key, {
      agentId: activeAgentId,
      pageSize: currentData?.pageSize || 30,
      withDetails: currentData?.withDetails,
    });
  };

  refreshAgentTopicsView = async (): Promise<void> => {
    const { activeAgentId } = this.#get();
    if (!activeAgentId) return;
    await this.#topicAgentView.revalidate(topicMapKey({ agentId: activeAgentId }));
  };

  /**
   * Next sidebar page with the params of the loaded head page. A bucket
   * seeded outside `useFetchTopics` (e.g. `internal_updateTopics`) pages with
   * its own descriptors.
   */
  loadMoreTopics = async (): Promise<void> => {
    const { activeAgentId, activeGroupId, topicDataMap } = this.#get();
    if (!activeAgentId && !activeGroupId) return;
    const key = topicMapKey({ agentId: activeAgentId, groupId: activeGroupId });
    const currentData = topicDataMap[key];

    await this.#topicList.loadMore(key, {
      agentId: activeAgentId,
      excludeStatuses: currentData?.excludeStatuses,
      excludeTriggers: currentData?.excludeTriggers,
      groupId: activeGroupId,
      includeTriggers: currentData?.includeTriggers,
      isInbox: currentData?.isInbox,
      onlyMine: currentData?.onlyMine,
      pageSize: currentData?.pageSize || useGlobalStore.getState().status.topicPageSize || 20,
      sortBy: currentData?.sortBy,
      withDetails: currentData?.withDetails,
    });
  };

  useSearchTopics = (
    keywords: string | undefined,
    {
      agentId,
      groupId,
      onlyMine,
    }: {
      agentId?: string;
      groupId?: string;
      onlyMine?: boolean;
    } = {},
  ): SWRResponse<ChatTopic[]> =>
    useSWR<ChatTopic[]>(
      keywords ? topicKeys.search(keywords, agentId, groupId, onlyMine || undefined) : null,
      () => topicService.searchTopics(keywords ?? '', agentId, groupId, onlyMine),
      {
        onSuccess: (data) => {
          // Search rows render the same status icon as the sidebar — pin
          // pending status writes here too (no tmp-row re-prepend: optimistic
          // rows don't belong in search results).
          this.#set(
            {
              isSearchingTopic: false,
              searchTopics: this.#reconcileFetchedTopics(data, undefined, 'server'),
            },
            false,
            n('useSearchTopics(success)', { keywords }),
          );
        },
      },
    );

  switchTopic = (id?: string | null, options?: SwitchTopicOptions): Promise<void> =>
    this.#switchTopic(id, options);

  removeSessionTopics = (scope: TopicBatchDeleteScope = 'own'): Promise<void> =>
    this.#removal.removeSessionTopics(scope);
  removeGroupTopics = (groupId: string, scope: TopicBatchDeleteScope = 'own'): Promise<void> =>
    this.#removal.removeGroupTopics(groupId, scope);
  removeAllTopics = (): Promise<void> => this.#removal.removeAllTopics();
  removeTopic = (id: string, removeFiles?: boolean): Promise<void> =>
    this.#removal.removeTopic(id, removeFiles);
  removeUnstarredTopic = (options?: RemoveUnstarredTopicOptions): Promise<void> =>
    this.#removal.removeUnstarredTopic(options);
  batchMoveTopicsToAgent = (topicIds: string[], targetAgentId: string): Promise<void> =>
    this.#removal.batchMoveTopicsToAgent(topicIds, targetAgentId);

  internal_updateTopicTitleInSummary = (id: string, title: string): void => {
    this.#get().internal_dispatchTopic(
      { type: 'updateTopic', id, value: { title } },
      'updateTopicTitleInSummary',
    );
  };

  /**
   * @param ownerContainerKey - Revalidate this `topicDataMap` bucket instead of
   *   the active agent/group one. Pass it whenever the affected row may live
   *   elsewhere (Agent Builder panels render another agent's conversation);
   *   omitting it refreshes whatever the page is showing.
   */
  refreshTopic = async (ownerContainerKey?: string): Promise<void> => {
    const { activeAgentId, activeGroupId } = this.#get();
    // Same container key the topic-list resource uses as its entry key.
    const containerKey =
      ownerContainerKey ?? topicMapKey({ agentId: activeAgentId, groupId: activeGroupId });
    const agentViewKey =
      ownerContainerKey ?? (activeAgentId ? topicMapKey({ agentId: activeAgentId }) : null);
    await Promise.all([
      this.#topicList.revalidate(containerKey),
      agentViewKey !== null && this.#topicAgentView.revalidate(agentViewKey),
    ]);
  };

  /** Re-read the active session's sidebar list alone, for a timer: the management page costs more. */
  refreshTopicList = async (): Promise<void> => {
    const { activeAgentId, activeGroupId } = this.#get();
    await this.#topicList.revalidate(
      topicMapKey({ agentId: activeAgentId, groupId: activeGroupId }),
    );
  };

  /** Re-read one topic's by-id detail; `fetch` also reads it when no view has it mounted. */
  refreshTopicDetail = (id: string, fetch?: boolean): Promise<unknown> =>
    fetch ? this.#topicDetail.fetch(id, { fresh: true }) : this.#topicDetail.revalidate(id);

  internal_replaceTopicId = (params: {
    agentId?: string;
    groupId?: string;
    nextId: string;
    previousId: string;
    value?: Partial<ChatTopic>;
  }): void => {
    const { agentId, groupId, nextId, previousId, value } = params;

    // The first-message optimistic topic starts as a client-only row. Once the
    // server returns the real id, keep the same row alive so title-summary
    // updates continue targeting the visible topic.
    this.#get().internal_dispatchTopic(
      {
        agentId,
        groupId,
        id: previousId,
        nextId,
        type: 'replaceTopicId',
        value,
      },
      n('replaceTopicId'),
    );

    if (previousId === nextId) return;

    this.#set(
      (state) => ({
        activeTopicId: state.activeTopicId === previousId ? nextId : state.activeTopicId,
      }),
      false,
      n('replaceTopicId/active'),
    );
  };

  internal_updateTopic = async (id: string, data: Partial<ChatTopic>): Promise<void> => {
    // The row is not necessarily in the active agent/group bucket — resolve the
    // one that holds it, so the revalidation lands where the topic is actually
    // rendered (see `getTopicContainerKeyById`).
    const { activeAgentId, activeGroupId } = this.#get();
    const containerKey =
      topicSelectors.getTopicContainerKeyById(id)(this.#get()) ??
      topicMapKey({ agentId: activeAgentId, groupId: activeGroupId });

    // One overlay per resource holding the topic (sidebar, management page,
    // detail); all commit or all roll back with the single server call.
    await this.#topicEntity.optimistic(id, patchTopic(data), () =>
      topicService.updateTopic(id, data),
    );
    if (data.title)
      void getHomeStoreState().syncRecentTopicTitle?.(id, data.title).catch(console.error);
    await this.#get().refreshTopic(containerKey);
  };

  /**
   * A message was saved in this topic: let the sidebar's Recent follow. Run code
   * calls it here because importing the home store from there closes an import cycle.
   */
  internal_touchRecentTopic = (topicId: string): void => {
    void getHomeStoreState().touchRecentTopic?.(topicId).catch(console.error);
  };

  #removeTopicDetails = (predicate: (topic: ChatTopic) => boolean): void => {
    for (const [id, topic] of Object.entries(this.#get().topicDetailMap))
      if (predicate(topic)) this.#topicDetail.remove(id);
  };

  /**
   * Apply a topic reducer to a bucket in `topicDataMap`. Scope on the payload
   * (`agentId`/`groupId`) wins; otherwise falls back to the currently active
   * agent/group bucket. Pass scope on the payload when the write originates
   * outside the active UI context — e.g. an agent run finishing after the
   * user switched agents (see `updateTopicStatus`).
   */
  internal_dispatchTopic = (payload: ChatTopicDispatch, action?: any): void => {
    // Devtools names now come from the resource bindings (`t/topicList/update` …).
    void action;
    // Track the optimistic-row lifecycle here, at the single funnel every
    // add / replace / delete goes through, so a caller cannot register a
    // placeholder and then forget to clear it.
    if (payload.type === 'addTopic' && payload.optimistic && payload.value.id) {
      const id = payload.value.id;
      if (!this.#get().creatingTopicIds.includes(id)) {
        this.#set(
          (state) => ({ creatingTopicIds: [...state.creatingTopicIds, id] }),
          false,
          n('creatingTopic/register'),
        );
      }
    } else if (
      (payload.type === 'replaceTopicId' || payload.type === 'deleteTopic') && // The row is no longer client-only: either the server confirmed it, or
      // the send rolled back and the row is gone.
      this.#get().creatingTopicIds.includes(payload.id)
    ) {
      this.#set(
        (state) => ({
          creatingTopicIds: state.creatingTopicIds.filter((creating) => creating !== payload.id),
        }),
        false,
        n('creatingTopic/release'),
      );
    }

    const { activeAgentId, activeGroupId } = this.#get();
    const scopedAgentId = payload.scope ? payload.agentId : (payload.agentId ?? activeAgentId);
    const scopedGroupId = payload.scope ? payload.groupId : (payload.groupId ?? activeGroupId);
    const key =
      payload.containerKey ??
      topicMapKey({
        agentId: scopedAgentId,
        groupId: scopedGroupId,
        scope: payload.scope,
      });

    switch (payload.type) {
      // Status / title patches and deletions are entity facts: they reach every
      // resource holding the topic and are persisted, so the next cold boot
      // never repaints them stale (e.g. a finished run's spinner).
      case 'updateTopic': {
        this.#topicEntity.update(payload.id, patchTopic(payload.value));
        return;
      }
      case 'deleteTopic': {
        this.#topicEntity.remove(payload.id);
        return;
      }
      // Adds and id swaps are list-structure placeholders until the server
      // list confirms them: memory only, in the target container.
      case 'addTopic': {
        this.#topicList.update(key, (bucket) => applyTopicDispatchToBucket(bucket, payload), {
          persist: false,
        });
        // The management page only gains the row once it has loaded that agent.
        this.#topicAgentView.update(
          key,
          (bucket) => bucket && applyTopicDispatchToBucket(bucket, payload),
          { persist: false },
        );
        return;
      }
      case 'replaceTopicId': {
        for (const slice of [this.#topicList, this.#topicAgentView])
          slice.update(key, (bucket) => applyTopicDispatchToBucket(bucket, payload), {
            persist: false,
          });
        const detail = this.#get().topicDetailMap[payload.id];
        if (detail && payload.nextId !== payload.id) {
          this.#topicDetail.remove(payload.id);
          this.#topicDetail.update(
            payload.nextId,
            () => ({ ...detail, ...payload.value, id: payload.nextId }),
            { persist: false },
          );
        }
      }
    }
  };

  internal_updateTopics = (
    agentId: string | undefined,
    params: {
      append?: boolean;
      currentPage?: number;
      groupId?: string;
      items: ChatTopic[];
      pageSize: number;
      total: number;
    },
  ): void => {
    const { total, pageSize, currentPage = 0, append = false, groupId } = params;
    const key = topicMapKey({ agentId, groupId });

    this.#topicList.update(
      key,
      (currentData) => {
        // Append mode keeps the existing items (optimistic rows included) in
        // front, so only pass them for reconciliation on full replacement.
        const items = this.#reconcileFetchedTopics(
          params.items,
          append ? undefined : currentData?.items,
          'cache',
        );
        const nextItems = append ? [...(currentData?.items || []), ...items] : items;

        return {
          currentPage,
          excludeStatuses: currentData?.excludeStatuses,
          excludeTriggers: currentData?.excludeTriggers,
          hasMore: total > nextItems.length,
          includeTriggers: currentData?.includeTriggers,
          isInbox: currentData?.isInbox,
          isExpandingPageSize: false,
          isLoadingMore: false,
          items: nextItems,
          onlyMine: currentData?.onlyMine,
          pageSize,
          sortBy: currentData?.sortBy,
          total,
        };
      },
      { persist: false },
    );
  };

  internal_updateTopicData = (key: string, data: Partial<TopicData>): void => {
    this.#topicList.update(key, (currentData) => currentData && { ...currentData, ...data }, {
      persist: false,
    });
  };
}

export type ChatTopicAction = Pick<ChatTopicActionImpl, keyof ChatTopicActionImpl>;
