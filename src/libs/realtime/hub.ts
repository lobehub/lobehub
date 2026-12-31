import {
  type GatewayMuxClient,
  type GatewayMuxStatus,
  isLlmRelayChannelId,
  type MuxOpLifecycleMessage,
} from '@lobechat/agent-gateway-client';

/**
 * A run's notice can reach the client before its database row reflects it (the server announces
 * the run, then writes its marker). Every run event is therefore delivered twice: at once, and
 * again after this delay, so a read that raced the write is repaired without waiting for a poll.
 */
export const RUN_SETTLE_DELAY_MS = 1500;
/** Runs whose last status is remembered for de-duplication; the oldest are forgotten first. */
const MAX_TRACKED_RUNS = 500;

/**
 * - `live`: the per-user gateway socket is up, so server-side changes arrive as invalidations
 *   and polling only needs to be a safety net.
 * - `connecting`: the socket should come up but is not up right now; notices sent meanwhile are
 *   lost, so views keep their fallback polling until it is.
 * - `off`: this deployment or client has no push (no gateway, protocol v1, or the socket gave
 *   up); polling is the only refresh.
 */
export type RealtimeStatus = 'connecting' | 'live' | 'off';

/** What a view listens for. Every subscriber also hears `resync` (see {@link RealtimeHub}). */
/** Topics the gateway socket announces. */
export type GatewayTopic =
  /** A Channel's public view changed; omit `channelId` to hear every Channel. */
  | { channelId?: string; kind: 'channel' }
  /** Something of the user's own changed, named by the server's `notifyUsers(topic)`. */
  | { kind: 'user'; topic: string }
  /**
   * One of the user's Agent runs changed status (started, finished, failed...). Narrow it with
   * `topicId`; omit it to hear every run.
   */
  | { kind: 'operation'; topicId?: string };

/**
 * A resource's change events, from its own SSE stream (`/webapi/resource/events`) rather than the
 * gateway socket. Narrow it with `events`; omit it to hear every event of the resource.
 */
export interface ResourceTopic {
  events?: string[];
  id: string;
  kind: 'resource';
  type: string;
}

/** What a view listens for. Every subscriber also hears `resync` (see {@link RealtimeHub}). */
export type RealtimeTopic = GatewayTopic | ResourceTopic;

export interface RealtimeResourceEvent {
  actorId?: string;
  data?: Record<string, unknown>;
  /** The event name, e.g. `lock.changed`. */
  event: string;
  id: string;
  kind: 'resource';
  type: string;
}

export interface RealtimeOperationEvent {
  kind: 'operation';
  meta?: MuxOpLifecycleMessage['meta'];
  operationId: string;
  status: MuxOpLifecycleMessage['status'];
}

export type RealtimeEvent =
  | { channelId: string; kind: 'channel' }
  | { kind: 'user'; topic: string }
  | RealtimeOperationEvent
  | RealtimeResourceEvent
  /**
   * The socket came up (or back after a drop). Notices are not replayed, so every view re-reads.
   */
  | { kind: 'resync' };

type Handler = (event: RealtimeEvent) => void;

export interface RealtimeMuxSource {
  /** Called once a client reports it cannot serve protocol v2 at all. */
  onUnavailable?: (mux: GatewayMuxClient) => void;
  /** Called on every `ensure`; returning a different client re-attaches to it. */
  resolve: () => GatewayMuxClient | undefined;
}

const matches = (topic: GatewayTopic, event: RealtimeEvent): boolean => {
  if (event.kind === 'resync') return true;
  if (topic.kind === 'channel')
    return event.kind === 'channel' && (!topic.channelId || topic.channelId === event.channelId);
  if (topic.kind === 'operation')
    return event.kind === 'operation' && (!topic.topicId || topic.topicId === event.meta?.topicId);
  return event.kind === 'user' && event.topic === topic.topic;
};

const toStatus = (status: GatewayMuxStatus): RealtimeStatus =>
  status === 'connected' ? 'live' : 'connecting';

/**
 * The one place the client learns that server data changed. It rides the per-user gateway
 * socket that agent runs already share, turns its invalidation notices into topic events, and
 * reports whether push is live so views can relax their polling only while it is.
 *
 * Notices carry no data: a handler re-reads through the API, which keeps authorization where
 * it is. Views must keep polling at their fallback cadence whenever the status is not `live`.
 */
export class RealtimeHub {
  #detach: (() => void) | undefined;
  /** Sockets that announce only runs, each with what detaches it. */
  #followed = new Map<GatewayMuxClient, () => void>();
  #handlers = new Set<{ handler: Handler; topic: GatewayTopic }>();
  #mux: GatewayMuxClient | undefined;
  /**
   * When each kind of notice last arrived, heard or not: a view that was not mounted reads them
   * through `noticedAt` to tell whether the copy it kept is still current.
   */
  #noticedAt = { channel: 0, resync: 0, run: 0, user: new Map<string, number>() };
  #runStatus = new Map<string, MuxOpLifecycleMessage['status']>();
  #settleTimers = new Set<ReturnType<typeof setTimeout>>();
  #status: RealtimeStatus = 'off';
  #statusListeners = new Set<() => void>();

  constructor(private readonly source: RealtimeMuxSource) {}

  get status(): RealtimeStatus {
    return this.#status;
  }

  /**
   * Whether every notice of a run arrives. An engine with a gateway of its own announces its runs
   * there, so views of runs relax their polling only while that socket is up as well.
   */
  get runStatus(): RealtimeStatus {
    if (this.#status !== 'live') return this.#status;
    return [...this.#followed.keys()].every(({ status }) => status === 'connected')
      ? 'live'
      : 'connecting';
  }

  /**
   * Also hear the runs of an engine that announces them on its own gateway. The caller dials the
   * socket. Idempotent.
   */
  follow = (mux: GatewayMuxClient): void => {
    if (this.#followed.has(mux)) return;
    const removers = [
      mux.on('lifecycle', (lifecycle) => this.#onLifecycle(lifecycle)),
      mux.on('status_changed', (status) => {
        this.#notifyStatus();
        // As for the shared socket: what was sent while it was down is lost.
        if (status === 'connected') this.#emit({ kind: 'resync' }, 'operation');
      }),
    ];
    this.#followed.set(mux, () => removers.forEach((remove) => remove()));
    this.#notifyStatus();
  };

  /**
   * The last moment something of `topics` may have changed: a notice of one of them, or a resync
   * (notices sent while the socket was down are lost). A copy read after it is current although
   * no view listened. `undefined` while push is not live: then nothing vouches for any copy.
   */
  noticedAt = (topics: readonly GatewayTopic[]): number | undefined => {
    const runs = topics.some((topic) => topic.kind === 'operation');
    if ((runs ? this.runStatus : this.#status) !== 'live') return;
    let at = this.#noticedAt.resync;
    for (const topic of topics) {
      const last =
        topic.kind === 'user'
          ? (this.#noticedAt.user.get(topic.topic) ?? 0)
          : topic.kind === 'channel'
            ? this.#noticedAt.channel
            : this.#noticedAt.run;
      at = Math.max(at, last);
    }
    return at;
  };

  /** Attach to the current socket (dialing it if needed). Idempotent and cheap. */
  ensure = (): void => {
    let mux: GatewayMuxClient | undefined;
    try {
      mux = this.source.resolve();
    } catch (error) {
      // Push is an optimization: failing to resolve the socket leaves views on plain polling.
      console.error('[realtime] could not resolve the gateway socket', error);
    }
    if (mux === this.#mux) return;
    this.#detach?.();
    this.#detach = undefined;
    this.#forgetRuns();
    this.#mux = mux;
    if (!mux || mux.isUnavailable) {
      this.#setStatus('off');
      return;
    }

    const removers = [
      mux.on('status_changed', (status) => this.#onStatus(status)),
      mux.on('channel_changed', ({ channelId }) => this.#emit({ channelId, kind: 'channel' })),
      mux.on('user_changed', ({ topic }) => this.#emit({ kind: 'user', topic })),
      mux.on('lifecycle', (lifecycle) => this.#onLifecycle(lifecycle)),
      mux.on('unavailable', () => {
        this.source.onUnavailable?.(mux);
        this.#detach?.();
        this.#detach = undefined;
        this.#setStatus('off');
      }),
    ];
    this.#detach = () => removers.forEach((remove) => remove());
    this.#onStatus(mux.status);
    mux.connect().catch(() => {
      // The mux retries with backoff and reports through `status_changed` / `unavailable`.
    });
  };

  subscribe = (topic: GatewayTopic, handler: Handler): (() => void) => {
    const entry = { handler, topic };
    this.#handlers.add(entry);
    return () => {
      this.#handlers.delete(entry);
    };
  };

  subscribeStatus = (listener: () => void): (() => void) => {
    this.#statusListeners.add(listener);
    return () => {
      this.#statusListeners.delete(listener);
    };
  };

  /** Forget the sockets, e.g. after the user-data context was reset. */
  reset = (): void => {
    this.#detach?.();
    this.#detach = undefined;
    this.#forgetRuns();
    this.#mux = undefined;
    for (const detach of this.#followed.values()) detach();
    this.#followed.clear();
    this.#setStatus('off');
  };

  /**
   * Every move into `live` resyncs, the first one included: a view that fetched while the socket
   * was still dialing missed any notice sent before it was up.
   */
  #onStatus(status: GatewayMuxStatus) {
    const next = toStatus(status);
    const resumed = next === 'live' && this.#status !== 'live';
    this.#setStatus(next);
    if (resumed) this.#emit({ kind: 'resync' });
  }

  /**
   * The hub repeats a run's status on every stored change; views care about transitions only,
   * so a repeat is dropped. A run that is `gone` is forgotten.
   */
  #onLifecycle({ meta, operationId, status }: MuxOpLifecycleMessage) {
    // A one-shot relay channel (a single LLM call outside any run) is not one of the user's runs.
    if (isLlmRelayChannelId(operationId)) return;
    const previous = this.#runStatus.get(operationId);
    this.#runStatus.delete(operationId);
    if (status !== 'gone') {
      this.#runStatus.set(operationId, status);
      if (this.#runStatus.size > MAX_TRACKED_RUNS)
        this.#runStatus.delete(this.#runStatus.keys().next().value!);
    }
    if (previous === status) return;
    const event: RealtimeOperationEvent = { kind: 'operation', meta, operationId, status };
    this.#emit(event);
    const timer = setTimeout(() => {
      this.#settleTimers.delete(timer);
      this.#emit(event);
    }, RUN_SETTLE_DELAY_MS);
    this.#settleTimers.add(timer);
  }

  #forgetRuns() {
    for (const timer of this.#settleTimers) clearTimeout(timer);
    this.#settleTimers.clear();
    this.#runStatus.clear();
  }

  #setStatus(status: RealtimeStatus) {
    if (status === this.#status) return;
    this.#status = status;
    this.#notifyStatus();
  }

  #notifyStatus() {
    for (const listener of this.#statusListeners) listener();
  }

  #stamp(event: RealtimeEvent, only?: GatewayTopic['kind']) {
    const now = Date.now();
    switch (event.kind) {
      case 'resync': {
        // A resync of a run-only socket says nothing about the shared socket's other notices.
        if (only === 'operation') this.#noticedAt.run = now;
        else this.#noticedAt.resync = now;
        break;
      }
      case 'user': {
        this.#noticedAt.user.set(event.topic, now);
        break;
      }
      case 'channel': {
        this.#noticedAt.channel = now;
        break;
      }
      case 'operation': {
        this.#noticedAt.run = now;
        break;
      }
    }
  }

  /** `only` keeps the event from views of another kind. */
  #emit(event: RealtimeEvent, only?: GatewayTopic['kind']) {
    this.#stamp(event, only);
    for (const { handler, topic } of this.#handlers) {
      if (!matches(topic, event) || (only && topic.kind !== only)) continue;
      try {
        handler(event);
      } catch (error) {
        console.error('[realtime] handler failed', error);
      }
    }
  }
}
