import { type AgentStreamEvent, isSessionTerminalEvent } from '@lobechat/agent-gateway-client';
import type {
  ModelWaitChange,
  TurnOpenCall,
  TurnViewEvent,
  TurnViewSnapshot,
} from '@lobechat/types';
import { turnOpenCallSchema } from '@lobechat/types';

import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { createTurnClient, type TurnClient, TurnRequestError } from '@/services/goAgentRuntime';
import { closeTurnTiming, turnFrame, turnSocketReady } from '@/utils/turnBrowserTiming';

import { modelWaitChange, modelWaitEvent, modelWaitOver, newerModelWait } from './modelWait';
import { parseTurnEvent, TurnProjection, viewPosition } from './turnProjection';
import { TurnText } from './turnText';

const maxPending = 128;

/** What a model request started with. */
interface Requested {
  llmCallId: string;
  model: string;
  provider: string;
}

type Pending = { frame: TurnViewEvent } | { chunk: AgentStreamEvent };

const stale = (a: TurnViewSnapshot, b: TurnViewSnapshot) => {
  // An authorization change always replaces the previous projection, even
  // when the read-only view trails the owner's epoch or history revision.
  if (a.scope !== b.scope) return false;
  if (a.generation !== b.generation) return a.generation < b.generation;
  if (a.epoch !== b.epoch) return a.epoch < b.epoch;
  // A turn that waits no longer reports the revision it reached.
  return viewPosition(a) < viewPosition(b);
};

/**
 * Exactly one authorized view per active gateway subscription. The WebSocket
 * subscribes first. Frames racing the read are replayed over its snapshot.
 * A gap invalidates this view alone and never the operation's socket cursor.
 */
export class TurnSubscription {
  /** The turn waits for a person. As on the previous engine, nothing more is streamed until then. */
  onParked?: () => void;
  /** The turn waits for a client that can call its model. It goes on in this stream. */
  onClientWait?: () => void;
  /** A model that only a device of the user reaches has to be called, or no longer is. */
  onModelCall?: (event: AgentStreamEvent) => void;
  /** A call that a window of the user has to run. */
  onToolCall?: (call: TurnOpenCall) => void;
  #projection?: TurnProjection;
  readonly #listeners = new Set<() => void>();
  readonly #abort = new AbortController();
  /** Until the gateway said that it replayed what it kept. */
  #replaying = true;
  #text = this.#newText();
  #requested?: Requested;
  /** The newest news about a model that keeps the turn waiting. */
  #modelWait?: ModelWaitChange;
  #pending: Pending[] = [];
  #fetching = false;
  #retry?: ReturnType<typeof setTimeout>;
  #attempts = 0;
  #resync = false;
  #waits: boolean;
  #waitsForClient = false;
  /** Calls the view was read for. Reading it again for the same one brings nothing new. */
  readonly #sought = new Set<string>();

  constructor(
    readonly operationId: string,
    readonly topicId: string,
    readonly emit: (event: AgentStreamEvent) => void,
    readonly client: TurnClient = createTurnClient(getActiveWorkspaceId()),
    readonly threadId?: string | null,
    /** Somebody just answered, and the turn may not have noticed yet. */
    answered = false,
  ) {
    this.#waits = !answered;
  }

  getSnapshot = (): TurnViewSnapshot | undefined => this.#projection?.view;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  dispose = () => {
    closeTurnTiming(this.operationId);
    this.onParked = undefined;
    this.onClientWait = undefined;
    this.onModelCall = undefined;
    this.onToolCall = undefined;
    this.#abort.abort();
    clearTimeout(this.#retry);
    this.#pending = [];
    this.#projection = undefined;
    this.#listeners.clear();
  };

  connected = () => {
    this.#replaying = true;
    turnSocketReady(this.operationId);
    this.refresh();
  };

  replayed = () => {
    this.#replaying = false;
  };

  refresh = () => {
    if (this.#abort.signal.aborted) return;
    if (this.#fetching) {
      this.#resync = true;
      return;
    }
    this.#attempts = 0;
    void this.#read();
  };

  accept = (event: AgentStreamEvent) => {
    if (this.#abort.signal.aborted) return;
    if (event.type === 'tool_execute') {
      const call = turnOpenCallSchema.safeParse({ ...event.data, kind: 'tool_execute' });
      const own = !event.operationId || event.operationId === this.operationId;
      if (own && call.success) this.onToolCall?.(call.data);
      return;
    }
    // Those of a sub-agent come over the stream of its parent, too.
    if (event.type === 'llm_execute' || event.type === 'llm_cancel') {
      this.onModelCall?.(event);
      return;
    }
    if (event.operationId && event.operationId !== this.operationId) {
      if (event.type !== 'turn_view') this.emit(event);
      return;
    }
    turnFrame(this.operationId, event, isSessionTerminalEvent(event));
    if (event.type === 'turn_view') {
      const frame = parseTurnEvent(event.data);
      if (!frame) {
        this.refresh();
        return;
      }
      if (!this.#fetching && this.#projection?.apply(frame)) {
        this.#notify();
        this.#observe();
        return;
      }
      this.#queue({ frame });
      return;
    }
    this.#modelWait = modelWaitChange(event) ?? this.#modelWait;
    if (!this.#text.forward(event, this.emit)) this.#queue({ chunk: event });
    else if (event.type === 'stream_start') this.#started(event);
  };

  /** A turn can change its model between two requests, and no frame of the view tells so. */
  #started({ data }: AgentStreamEvent) {
    const { llmCallId, model, provider } = data ?? {};
    if (!llmCallId || llmCallId !== this.#text.llmCallId || !model || !provider) return;
    this.#requested = { llmCallId, model, provider };
    if (this.#showRequested()) this.#notify();
  }

  #showRequested(): boolean {
    const view = this.#projection?.view;
    if (!this.#requested || view?.scope !== 'owner') return false;
    const { model, provider } = this.#requested;
    if (view.model === model && view.provider === provider) return false;
    this.#projection!.view = { ...view, model, provider };
    return true;
  }

  /** Nothing is sent while a model is silent, so a window that was away learns of it only here. */
  #seedModelWait({ modelWait }: TurnViewSnapshot, before?: ModelWaitChange) {
    // Without one in a view that was read after a notice, that notice is over.
    const isOver = !modelWait && before && before === this.#modelWait;
    const change = modelWait ?? (isOver && modelWaitOver(before));
    if (!change) return;
    this.#modelWait = newerModelWait(change, this.#modelWait);
    this.emit(modelWaitEvent(this.operationId, change));
  }

  #newText() {
    return new TurnText(() => this.#replaying);
  }

  #queue(pending: Pending) {
    if (this.#pending.length >= maxPending) {
      this.#pending = [];
      this.#resync = true;
    }
    this.#pending.push(pending);
    if (!this.#fetching && !this.#retry) this.refresh();
  }

  async #read() {
    this.#fetching = true;
    this.#resync = false;
    clearTimeout(this.#retry);
    this.#retry = undefined;
    const before = this.#modelWait;
    try {
      const snapshot = await this.client.view(this.operationId, this.#abort.signal);
      if (this.#abort.signal.aborted) return;
      if (snapshot.operationId !== this.operationId) {
        this.#resync = true;
        return;
      }
      if (this.#projection && stale(snapshot, this.#projection.view)) {
        this.#resync = true;
        return;
      }
      if (this.#projection && this.#projection.view.scope !== snapshot.scope) {
        this.#pending = [];
        this.#text = this.#newText();
      }
      for (const id of this.#projection?.unknownCalls ?? []) this.#sought.add(id);
      this.#projection = new TurnProjection(snapshot);
      this.#text.seed(this.#projection.view, this.emit);
      this.#seedModelWait(snapshot, before);
      // The read may have begun before the request that is shown.
      if (snapshot.llmCallId && this.#text.isPast(snapshot.llmCallId)) this.#showRequested();
      const pending = this.#pending;
      this.#pending = [];
      for (const item of pending) {
        const ok =
          'frame' in item
            ? item.frame.scope !== snapshot.scope || this.#projection.apply(item.frame)
            : this.#text.forward(item.chunk, this.emit);
        if (!ok) {
          this.#resync = true;
          this.#pending.push(item);
        }
      }
      this.#notify();
      this.#observe();
    } catch (error) {
      if (error instanceof TurnRequestError && [401, 403, 404, 410].includes(error.status)) {
        this.#projection = undefined;
        this.#text = this.#newText();
        this.#pending = [];
        this.#notify();
        this.#resync = false;
      } else this.#resync = true;
    } finally {
      this.#fetching = false;
      if (this.#resync && !this.#abort.signal.aborted && this.#attempts < 4) {
        this.#retry = setTimeout(() => void this.#read(), 150 * 2 ** this.#attempts++);
      }
    }
  }

  #observe() {
    const view = this.#projection?.view;
    // Only what is stored tells for what the turn waits.
    if (view?.status === 'waiting') {
      this.#waits = true;
      this.refresh();
      return;
    }
    if (view?.status === 'waiting_for_human' && this.#waits) this.onParked?.();
    const waitedForClient = this.#waitsForClient;
    this.#waitsForClient = view?.status === 'waiting_for_client';
    if (this.#waitsForClient && !waitedForClient) this.onClientWait?.();
    for (const call of view?.openCalls ?? [])
      if (call.kind === 'tool_execute') this.onToolCall?.(call);
    if (this.#projection?.unknownCalls.some((id) => !this.#sought.has(id))) this.refresh();
  }

  #notify() {
    for (const listener of this.#listeners) listener();
  }
}
