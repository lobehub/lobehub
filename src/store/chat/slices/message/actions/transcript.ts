import { REALTIME_USER_TOPICS } from '@lobechat/const';
import { type ConversationContext } from '@lobechat/types';
import debug from 'debug';
import { useEffect, useRef } from 'react';
import { type StoreApi, useStore } from 'zustand';

import {
  getTopicsStatus,
  liveRefreshInterval,
  type RealtimeTopic,
  RUN_LIVE_REFRESH_MS,
  subscribeRealtimeTopic,
  subscribeTopicsStatus,
} from '@/libs/realtime';
import { messageService } from '@/services/message';
import {
  getMessageListCacheIdentity,
  getMessageListFetchPolicy,
  getMessageListWindowOlderCursor,
  supportsRoundCursor,
} from '@/services/message/cache';
import { conversationMessagesResource } from '@/services/message/replica';
import { operationSelectors } from '@/store/chat/slices/operation/selectors';
import { topicSelectors } from '@/store/chat/slices/topic/selectors';
import { type ChatStore } from '@/store/chat/store';
import {
  backoffPollInterval,
  hasPendingInterventions,
  INTERVENTION_REFRESH_INTERVAL,
  pendingInterventionIds,
} from '@/store/chat/utils/interventionSync';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { type StoreSetter } from '@/store/types';
import { isPageVisible } from '@/utils/client/pageVisibility';

import { getMessageTranscript } from '../transcript';

/** Matches the `getInterventionSnapshot` input cap in the lambda router. */
const INTERVENTION_STATUS_BATCH_SIZE = 50;

/** Set once the server proved it lacks the snapshot probe (an older deployment). */
let snapshotUnsupported = false;

/** tRPC's answer for a procedure the server does not have. */
const isMissingProcedure = (error: unknown) =>
  error instanceof Error && /no procedure found/i.test(error.message);

/** Test hook: forget a previous server's missing probe. */
export const resetInterventionSnapshotSupport = () => {
  snapshotUnsupported = false;
};

const log = debug('lobe-store:message-transcript');

/** Fetch flags of a transcript sync. The rows live in `dbMessagesMap`. */
export interface MessageSyncResult {
  error: unknown;
  /** A first fetch is in flight and nothing is on screen yet. */
  isLoading: boolean;
  isValidating: boolean;
  /** Re-run the head sync. */
  mutate: () => Promise<unknown>;
}

export interface MessageSyncOptions {
  refreshInterval?: number;
  /**
   * Override SWR's default focus revalidate. Pass `false` while a streaming
   * flow owns the in-memory rows so a focus refetch doesn't clobber them with
   * a stale DB snapshot.
   */
  revalidateOnFocus?: boolean;
  /** No read at all (e.g. while another flow owns the data). */
  skipFetch?: boolean;
  /** Re-read the head after a parked intervention run completes (main topics only). */
  syncInterventions?: boolean;
}

type Setter = StoreSetter<ChatStore>;

/**
 * Reads of the transcript replica: the mounted sync, paging older history,
 * pre-paint hydration and run-end persistence.
 */
export class MessageTranscriptActionImpl {
  readonly #api: StoreApi<ChatStore>;
  readonly #get: () => ChatStore;
  readonly #set: Setter;

  constructor(set: Setter, get: () => ChatStore, api?: unknown) {
    this.#api = api as StoreApi<ChatStore>;
    this.#set = set;
    this.#get = get;
  }

  get #transcript() {
    return getMessageTranscript(this.#set, this.#get);
  }

  /**
   * Persist a conversation's settled transcript. Runs when an agent run ends,
   * including for a conversation no view shows any more.
   */
  internal_settleTranscript = (context: ConversationContext): void => {
    this.#transcript.settle(context);
  };

  /**
   * Load one round-aligned page of history older than the server's
   * newest-first window and prepend it to the transcript. No-ops while a page
   * is in flight, once the beginning is reached, or before the conversation
   * has server-backed rows. Never rejects: resolves the failure instead.
   * `started` tells whether a page was requested; `onStart` runs right before.
   */
  loadEarlierMessages = async (
    context: ConversationContext,
    options?: { onStart?: () => void },
  ): Promise<{ error?: unknown; started: boolean }> => {
    const skipped = { started: false };
    if (!context.agentId || !context.topicId) return skipped;
    if (context.messageReadMode === 'forward') return skipped;

    const { slice } = this.#transcript;
    const key = this.#transcript.keyOf(context);
    const read = () => this.#transcript.read(key);
    const view = read();
    if (!view || view.isLoadingMore) return skipped;

    // A transcript not yet confirmed by a sync (seeded by a send, or painted
    // from storage) pages from the window cursor this session already fetched.
    // A cursor rebuilt from a row's millisecond `createdAt` would skip older
    // rows sharing that millisecond, so a round-cursor read waits for it.
    if (
      this.#get().messageReplica.entries[key]?.source !== 'server' &&
      view.nextCursor === undefined
    ) {
      const windowCursor = getMessageListWindowOlderCursor(context);
      if (windowCursor === undefined && supportsRoundCursor(context)) return skipped;
      if (windowCursor !== undefined)
        slice.update(
          key,
          (data) => data && { ...data, hasMore: windowCursor !== null, nextCursor: windowCursor },
          { persist: false },
        );
    }
    if (!read()?.hasMore) return skipped;

    options?.onStart?.();
    await slice.loadMore(key, context);
    const error = read()?.loadMoreError;
    if (error) log('[loadEarlierMessages] failed | key=%s | %O', messageMapKey(context), error);
    return { error: error ?? undefined, started: true };
  };

  /**
   * Load the rounds after a forward transcript's loaded pages and append them.
   * No-ops for a newest-first transcript, while a page is in flight, and once
   * the topic's end is reached. Never rejects: resolves the failure instead.
   */
  loadLaterMessages = async (
    context: ConversationContext,
    options?: { onStart?: () => void },
  ): Promise<{ error?: unknown; started: boolean }> => {
    const skipped = { started: false };
    if (context.messageReadMode !== 'forward') return skipped;

    const key = this.#transcript.keyOf(context);
    const view = this.#transcript.read(key);
    if (!view?.hasMore || view.isLoadingMore) return skipped;

    options?.onStart?.();
    await this.#transcript.slice.loadMore(key, context);
    const error = this.#transcript.read(key)?.loadMoreError;
    if (error) log('[loadLaterMessages] failed | key=%s | %O', messageMapKey(context), error);
    return { error: error ?? undefined, started: true };
  };

  /**
   * Seed a conversation's persisted transcript before its route commits, so a
   * topic opened before paints from local data instead of a skeleton. Rows
   * already in memory (this session's, or streamed) are newer and stay.
   */
  preHydrateMessages = async (context: ConversationContext): Promise<boolean> => {
    const { slice } = this.#transcript;
    const scope = conversationMessagesResource.scope.get();
    // The slot may still hold the previous identity's rows (a session that
    // ended before the identity round-trip landed); drop them before seeding.
    slice.ensureScope(scope);
    return slice.hydrate(context, scope);
  };

  /**
   * Keep a conversation's transcript in sync while a view shows it.
   *
   * Main topics also watch parked intervention runs: an answer given on
   * another device settles the pending card, and the run's `runningOperation`
   * marker is published for the gateway reconnect.
   */
  useFetchMessages = (
    context: ConversationContext,
    options?: MessageSyncOptions,
  ): MessageSyncResult => {
    const { slice, headResolutions, pendingInterventions } = this.#transcript;
    const { skipFetch, revalidateOnFocus, refreshInterval = 0 } = options ?? {};
    // No read for a conversation without a server topic yet (new conversation
    // state): there is no server data, only local optimistic rows, and an
    // empty answer would overwrite them.
    const shouldFetch = !skipFetch && !!context.agentId && !!context.topicId;
    const syncKey = getMessageListCacheIdentity(context);
    // Shared views use share-authorized services; thread runs do not own the
    // topic's main runningOperation marker. Keep their existing refresh path.
    const syncContinuation =
      !!options?.syncInterventions &&
      !context.agentShareId &&
      !context.topicShareId &&
      !context.threadId;
    const result = slice.useSync(
      { ...context, syncInterventions: syncContinuation },
      {
        ...getMessageListFetchPolicy(context),
        enabled: shouldFetch,
        // Pending cards must observe answers from another device before the
        // normal message cache's 30-second verification window expires.
        ...((refreshInterval > 0 || pendingInterventions.has(syncKey)) && {
          dedupingInterval: 1000,
        }),
        onSuccess: (fetched) => {
          const resolution = Array.isArray(fetched) ? headResolutions.get(fetched) : undefined;
          if (!resolution || !context.topicId) return;
          headResolutions.delete(fetched as never);
          const { completed, isStreaming, mergedMessages, ownsTopic, snapshot } = resolution;

          // Do not replace a topic marker claimed by a local send or newer push.
          if (!snapshot || hasPendingInterventions(mergedMessages) || !ownsTopic) return;
          if (completed && !isStreaming) pendingInterventions.delete(syncKey);
          const chat = this.#get();
          const currentTopic = topicSelectors.getTopicById(context.topicId)(chat);
          const runningOperation = snapshot.topic?.metadata?.runningOperation;
          if (
            !runningOperation ||
            currentTopic?.metadata?.runningOperation?.operationId === runningOperation.operationId
          )
            return;
          // Publish the marker for useGatewayReconnect; it owns connection
          // deduplication and retry. Do not open a second socket here.
          if (currentTopic) {
            chat.internal_dispatchTopic({
              agentId: context.agentId,
              containerKey: topicSelectors.getTopicContainerKeyById(context.topicId)(chat),
              groupId: context.groupId,
              id: context.topicId,
              type: 'updateTopic',
              value: { metadata: { ...currentTopic.metadata, runningOperation } },
            });
          } else if (snapshot.topic) {
            this.#set({
              topicDetailMap: { ...chat.topicDetailMap, [context.topicId]: snapshot.topic },
            });
          }
        },
        refreshWhenHidden: false,
        refreshWhenOffline: false,
        ...(revalidateOnFocus !== undefined && { revalidateOnFocus }),
      },
    );

    // Poll on our own timer rather than SWR's `refreshInterval`: SWR clears a
    // request's dedupe record after the `dedupingInterval` of the key's FIRST
    // render, so a poll that starts after the conversation's first read (a
    // card that arrived over the stream) was deduped for the whole 30s list
    // window and another device's answer showed up that late. Each tick
    // re-reads the interval: the pending set changes without a render.
    const bucket = messageMapKey(context);
    const revalidateRef = useRef(result.revalidate);
    revalidateRef.current = result.revalidate;
    const validatingRef = useRef(result.isValidating);
    validatingRef.current = result.isValidating;
    useEffect(() => {
      if (!shouldFetch) return;
      // A pending card settles by an answer (the `interventions` notice) or by its run going on
      // (a run notice in this topic). While both are live the card's poll is only a safety net.
      const settleTopics: RealtimeTopic[] =
        syncContinuation && context.topicId
          ? [
              { kind: 'operation', topicId: context.topicId },
              { kind: 'user', topic: REALTIME_USER_TOPICS.interventions },
            ]
          : [];
      const intervalOf = () => {
        const base =
          syncContinuation && pendingInterventions.has(syncKey)
            ? INTERVENTION_REFRESH_INTERVAL
            : refreshInterval;
        return settleTopics.length > 0 && base > 0
          ? liveRefreshInterval(getTopicsStatus(settleTopics), base, RUN_LIVE_REFRESH_MS)
          : base;
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cancelled = false;
      /** A tick is reading; its `finally` schedules the next one. */
      let inFlight = false;
      /** Start of the current uninterrupted polling run; drives the backoff. */
      let pollingSince: number | undefined;
      /** Cards pending when `pollingSince` was set; a newly raised card restarts the fast window. */
      let pollingFor: string | undefined;
      /** Snapshot revision seen by the previous status poll. */
      let lastRevision: string | undefined;
      const pendingCardIds = () => pendingInterventionIds(this.#get().dbMessagesMap[bucket] ?? []);
      const next = () => {
        // A read still in flight when the effect re-ran must not restart this chain.
        if (cancelled || inFlight) return;
        clearTimeout(timer);
        const base = intervalOf();
        if (base <= 0) return;
        // Read from the store, not a subscription: a re-render here would
        // reorder this hook against the sync it drives.
        const pendingCards = pendingCardIds().join(',');
        if (pollingSince === undefined || pollingFor !== pendingCards) {
          pollingSince = Date.now();
          pollingFor = pendingCards;
        }
        timer = setTimeout(tick, backoffPollInterval(base, Date.now() - pollingSince));
      };
      /**
       * Whether this tick must re-read the transcript. While cards wait for an
       * answer, ask only for a snapshot of them: the full page can be
       * megabytes, and an unanswered card can stay pending for days, so an open
       * tab used to re-read it every tick all that time. The page is re-read
       * once a card settled, the topic changed (revision moved), or the probe
       * failed.
       */
      const needsRead = async () => {
        const ids = pendingCardIds();
        if (
          !syncContinuation ||
          !context.topicId ||
          snapshotUnsupported ||
          ids.length === 0 ||
          ids.length > INTERVENTION_STATUS_BATCH_SIZE
        )
          return true;
        try {
          const { revision, statuses } = await messageService.getInterventionSnapshot(
            context.topicId,
            ids,
          );
          // The first probe of a chain has no baseline: a card edited between
          // the page read and this probe would otherwise never be re-read, so
          // it re-reads once.
          const changed = lastRevision !== revision;
          lastRevision = revision;
          return changed || ids.some((id) => statuses[id] !== 'pending');
        } catch (error) {
          // A server without the probe answers every tick with the same error;
          // stop asking for the rest of the session.
          if (isMissingProcedure(error)) snapshotUnsupported = true;
          log('[poll] snapshot read failed | key=%s | %O', bucket, error);
          return true;
        }
      };
      const tick = () => {
        if (cancelled || inFlight) return;
        const visible = isPageVisible();
        const online = typeof navigator === 'undefined' || navigator.onLine !== false;
        if (visible && online && !validatingRef.current) {
          inFlight = true;
          void needsRead()
            .then((read) => (read && !cancelled ? revalidateRef.current() : undefined))
            .finally(() => {
              inFlight = false;
              next();
            });
          return;
        }
        next();
      };
      // A card raised while the chain sits in a long backed-off wait must not
      // wait that long: restart at the base interval as soon as it appears.
      let knownRows = this.#get().dbMessagesMap[bucket];
      let knownIds = new Set(pendingCardIds());
      const unsubscribe = this.#api.subscribe((state) => {
        const rows = state.dbMessagesMap[bucket];
        if (rows === knownRows) return;
        knownRows = rows;
        const ids = pendingInterventionIds(rows ?? []);
        const raised = ids.some((id) => !knownIds.has(id));
        knownIds = new Set(ids);
        if (raised) next();
      });
      // Returning to the window answers "was it answered elsewhere?" at once,
      // even while SWR throttles focus revalidation.
      const onReturn = () => {
        if (!isPageVisible() || !pendingInterventions.has(syncKey)) return;
        clearTimeout(timer);
        tick();
      };
      const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined';
      if (hasDom) {
        window.addEventListener('focus', onReturn);
        document.addEventListener('visibilitychange', onReturn);
      }
      // A notice answers "was it settled?" at once; push going up or down re-times the wait.
      // Gate on the rows too: a card that came in over the run stream is on screen before any
      // head read has registered it as pending.
      const onNotice = () => {
        if (!pendingInterventions.has(syncKey) && pendingCardIds().length === 0) return;
        clearTimeout(timer);
        tick();
      };
      const unsubscribeNotices =
        settleTopics.length > 0
          ? [
              ...settleTopics.map((topic) => subscribeRealtimeTopic(topic, onNotice)),
              subscribeTopicsStatus(settleTopics, next),
            ]
          : [];
      next();
      return () => {
        cancelled = true;
        clearTimeout(timer);
        unsubscribe();
        unsubscribeNotices.forEach((off) => off());
        if (hasDom) {
          window.removeEventListener('focus', onReturn);
          document.removeEventListener('visibilitychange', onReturn);
        }
      };
    }, [shouldFetch, syncContinuation, syncKey, refreshInterval]);

    // Streamed chunks stay in memory; the transcript is persisted once the
    // run settles, so a reload restores the finished reply.
    const isStreaming = useStore(
      this.#api,
      operationSelectors.isAgentRuntimeRunningByContext(context),
    );
    const wasStreamingRef = useRef({ bucket, running: isStreaming });
    useEffect(() => {
      if (
        wasStreamingRef.current.bucket === bucket &&
        wasStreamingRef.current.running &&
        !isStreaming
      )
        this.#transcript.settle(context);
      wasStreamingRef.current = { bucket, running: isStreaming };
    }, [isStreaming, bucket]);

    const hasRows = useStore(this.#api, (s) => !!s.dbMessagesMap[bucket]);

    return {
      error: result.error,
      isLoading: result.isValidating && !hasRows,
      isValidating: result.isValidating,
      mutate: result.revalidate,
    };
  };
}

export type MessageTranscriptAction = Pick<
  MessageTranscriptActionImpl,
  keyof MessageTranscriptActionImpl
>;
