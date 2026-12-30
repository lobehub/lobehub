import type { RealtimeEvent, RealtimeStatus, ResourceTopic } from './hub';

/** Callbacks one opened stream reports through. */
export interface ResourceStreamHandlers {
  /** The stream ended. `status` is the HTTP status when the server refused it. */
  onEnd: (status?: number) => void;
  /** A named event of the resource arrived. */
  onEvent: (event: string, payload: { actorId?: string; data?: Record<string, unknown> }) => void;
  /** The server sent `ready`; `reliable` is false when it may miss events (no Redis). */
  onReady: (ready: { reliable: boolean }) => void;
}

/** Open a stream and return what closes it. */
export type ResourceStreamOpener = (url: string, handlers: ResourceStreamHandlers) => () => void;

interface ResourceEventSourceOptions {
  open: ResourceStreamOpener;
  /** Delay before reopening after the `attempt`-th failure in a row (0-based). */
  retryDelay?: (attempt: number) => number;
}

type Handler = (event: RealtimeEvent) => void;

interface Entry {
  attempt: number;
  close?: () => void;
  /** Bumped per open, so callbacks from a stream already replaced are ignored. */
  generation: number;
  handlers: Set<{ events?: string[]; handler: Handler }>;
  retry?: ReturnType<typeof setTimeout>;
  status: RealtimeStatus;
}

const MAX_RETRY_MS = 30_000;
const defaultRetryDelay = (attempt: number) => Math.min(1000 * 2 ** attempt, MAX_RETRY_MS);

/** A refusal the server will repeat until something changes (no access, gone, bad request). */
const isTerminal = (status?: number) => status !== undefined && status >= 400 && status < 500;

const keyOf = ({ id, type }: Pick<ResourceTopic, 'id' | 'type'>) => `${type}:${id}`;

export const resourceEventsUrl = ({ id, type }: Pick<ResourceTopic, 'id' | 'type'>) =>
  `/webapi/resource/events?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`;

/**
 * The client half of the resource SSE stream: one stream per resource however many views listen,
 * closed with the last of them. A resource is `live` only while its stream is open and the
 * server said it hears every instance (`reliable`); otherwise views keep their fallback poll.
 * Each (re)open sends `resync`, because events are not replayed. A drop or a server error
 * reopens with backoff; a 4xx stays closed (`off`) until the views subscribe again.
 */
export class ResourceEventSource {
  #entries = new Map<string, Entry>();
  #statusListeners = new Set<() => void>();
  readonly #open: ResourceStreamOpener;
  readonly #retryDelay: (attempt: number) => number;

  constructor({ open, retryDelay = defaultRetryDelay }: ResourceEventSourceOptions) {
    this.#open = open;
    this.#retryDelay = retryDelay;
  }

  statusOf = (ref: Pick<ResourceTopic, 'id' | 'type'>): RealtimeStatus =>
    this.#entries.get(keyOf(ref))?.status ?? 'off';

  subscribe = (topic: ResourceTopic, handler: Handler): (() => void) => {
    const key = keyOf(topic);
    let entry = this.#entries.get(key);
    if (!entry) {
      entry = { attempt: 0, generation: 0, handlers: new Set(), status: 'connecting' };
      this.#entries.set(key, entry);
      this.#connect(key, topic, entry);
      this.#notifyStatus();
    }
    const subscription = { events: topic.events, handler };
    entry.handlers.add(subscription);
    return () => {
      const current = this.#entries.get(key);
      if (!current) return;
      current.handlers.delete(subscription);
      if (current.handlers.size > 0) return;
      clearTimeout(current.retry);
      current.close?.();
      this.#entries.delete(key);
      this.#notifyStatus();
    };
  };

  subscribeStatus = (listener: () => void): (() => void) => {
    this.#statusListeners.add(listener);
    return () => {
      this.#statusListeners.delete(listener);
    };
  };

  #connect(key: string, ref: ResourceTopic, entry: Entry) {
    const generation = ++entry.generation;
    const current = () => this.#entries.get(key) === entry && entry.generation === generation;

    entry.close = this.#open(resourceEventsUrl(ref), {
      onEnd: (status) => {
        if (!current()) return;
        entry.close = undefined;
        if (isTerminal(status)) return this.#setStatus(entry, 'off');
        this.#setStatus(entry, 'connecting');
        const delay = this.#retryDelay(entry.attempt);
        entry.attempt += 1;
        entry.retry = setTimeout(() => {
          if (this.#entries.get(key) === entry) this.#connect(key, ref, entry);
        }, delay);
      },
      onEvent: (event, { actorId, data }) => {
        if (!current()) return;
        this.#emit(entry, { actorId, data, event, id: ref.id, kind: 'resource', type: ref.type });
      },
      onReady: ({ reliable }) => {
        if (!current()) return;
        entry.attempt = 0;
        this.#setStatus(entry, reliable ? 'live' : 'connecting');
        this.#emit(entry, { kind: 'resync' });
      },
    });
  }

  #emit(entry: Entry, event: RealtimeEvent) {
    for (const { events, handler } of entry.handlers) {
      if (event.kind === 'resource' && events && !events.includes(event.event)) continue;
      try {
        handler(event);
      } catch (error) {
        console.error('[realtime] resource handler failed', error);
      }
    }
  }

  #setStatus(entry: Entry, status: RealtimeStatus) {
    if (entry.status === status) return;
    entry.status = status;
    this.#notifyStatus();
  }

  #notifyStatus() {
    for (const listener of this.#statusListeners) listener();
  }
}
