import type { GatewayMuxClient, GatewayMuxStatus } from '@lobechat/agent-gateway-client';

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
export type RealtimeTopic =
  /** A Channel's public view changed; omit `channelId` to hear every Channel. */
  | { channelId?: string; kind: 'channel' }
  /** Something of the user's own changed, named by the server's `notifyUsers(topic)`. */
  | { kind: 'user'; topic: string };

export type RealtimeEvent =
  | { channelId: string; kind: 'channel' }
  | { kind: 'user'; topic: string }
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

const matches = (topic: RealtimeTopic, event: RealtimeEvent): boolean => {
  if (event.kind === 'resync') return true;
  if (topic.kind === 'channel')
    return event.kind === 'channel' && (!topic.channelId || topic.channelId === event.channelId);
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
  #handlers = new Set<{ handler: Handler; topic: RealtimeTopic }>();
  #mux: GatewayMuxClient | undefined;
  #status: RealtimeStatus = 'off';
  #statusListeners = new Set<() => void>();

  constructor(private readonly source: RealtimeMuxSource) {}

  get status(): RealtimeStatus {
    return this.#status;
  }

  /** Attach to the current socket (dialing it if needed). Idempotent and cheap. */
  ensure = (): void => {
    const mux = this.source.resolve();
    if (mux === this.#mux) return;
    this.#detach?.();
    this.#detach = undefined;
    this.#mux = mux;
    if (!mux || mux.isUnavailable) {
      this.#setStatus('off');
      return;
    }

    const removers = [
      mux.on('status_changed', (status) => this.#onStatus(status)),
      mux.on('channel_changed', ({ channelId }) => this.#emit({ channelId, kind: 'channel' })),
      mux.on('user_changed', ({ topic }) => this.#emit({ kind: 'user', topic })),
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

  subscribe = (topic: RealtimeTopic, handler: Handler): (() => void) => {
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

  /** Forget the socket, e.g. after the user-data context was reset. */
  reset = (): void => {
    this.#detach?.();
    this.#detach = undefined;
    this.#mux = undefined;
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

  #setStatus(status: RealtimeStatus) {
    if (status === this.#status) return;
    this.#status = status;
    for (const listener of this.#statusListeners) listener();
  }

  #emit(event: RealtimeEvent) {
    for (const { handler, topic } of this.#handlers) {
      if (!matches(topic, event)) continue;
      try {
        handler(event);
      } catch (error) {
        console.error('[realtime] handler failed', error);
      }
    }
  }
}
