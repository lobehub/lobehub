import { type AgentStreamEvent, isSessionTerminalEvent } from '@lobechat/agent-gateway-client';
import type { LoopViewEvent, LoopViewSnapshot } from '@lobechat/types';

import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { createLoopClient, type LoopClient, LoopRequestError } from '@/services/agentLoop';
import { closeLoopTiming, loopFrame, loopSocketReady } from '@/utils/loopBrowserTiming';

import { LoopProjection, type LoopView, parseLoopEvent } from './loopProjection';
import { LoopText } from './loopText';

const maxPending = 128;

type Pending = { frame: LoopViewEvent } | { chunk: AgentStreamEvent };

const stale = (a: LoopViewSnapshot, b: LoopViewSnapshot) => {
  // An authorization change always replaces the previous projection, even
  // when the read-only view trails the owner's epoch or history revision.
  if (a.scope !== b.scope) return false;
  if (a.generation !== b.generation) return a.generation < b.generation;
  if (a.epoch !== b.epoch) return a.epoch < b.epoch;
  return a.historyRev < b.historyRev || a.viewSeq < b.viewSeq;
};

/**
 * Exactly one authorized view per active gateway subscription. The WebSocket
 * subscribes first. Frames racing the read are replayed over its snapshot.
 * A gap invalidates this view alone and never the operation's socket cursor.
 */
export class LoopSubscription {
  browserAction?: (actionId: string) => 'execute' | 'retryReceipt' | undefined;
  executeHere?: (actionId: string) => Promise<void>;
  #projection?: LoopProjection;
  readonly #listeners = new Set<() => void>();
  readonly #abort = new AbortController();
  #text = new LoopText();
  #pending: Pending[] = [];
  #fetching = false;
  #retry?: ReturnType<typeof setTimeout>;
  #attempts = 0;
  #resync = false;

  constructor(
    readonly operationId: string,
    readonly topicId: string,
    readonly emit: (event: AgentStreamEvent) => void,
    readonly client: LoopClient = createLoopClient(getActiveWorkspaceId()),
    readonly threadId?: string | null,
  ) {}

  getSnapshot = (): LoopView | undefined => this.#projection?.view;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  dispose = () => {
    closeLoopTiming(this.operationId);
    this.executeHere = undefined;
    this.browserAction = undefined;
    this.#abort.abort();
    clearTimeout(this.#retry);
    this.#pending = [];
    this.#projection = undefined;
    this.#listeners.clear();
  };

  connected = () => {
    loopSocketReady(this.operationId);
    this.refresh();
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
    // A Go socket can announce a proposal but cannot authorize an execution.
    if (event.type === 'tool_execute' || event.type === 'llm_execute') return;
    if (event.operationId && event.operationId !== this.operationId) {
      if (event.type !== 'loop_view') this.emit(event);
      return;
    }
    loopFrame(this.operationId, event, isSessionTerminalEvent(event));
    if (event.type === 'loop_view') {
      const frame = parseLoopEvent(event.data);
      if (!frame) {
        this.refresh();
        return;
      }
      if (!this.#fetching && this.#projection?.apply(frame)) {
        this.#notify();
        return;
      }
      this.#queue({ frame });
      return;
    }
    if (!this.#text.forward(event, this.emit)) this.#queue({ chunk: event });
  };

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
    try {
      const snapshot = await this.client.view(this.operationId, this.#abort.signal);
      if (this.#abort.signal.aborted) return;
      if (snapshot.operationId !== this.operationId) {
        this.#resync = true;
        return;
      }
      if (this.#projection && stale(snapshot, this.#projection.view)) {
        if (!this.#projection.confirmDirectories(snapshot)) {
          this.#resync = true;
          return;
        }
      } else {
        if (this.#projection && this.#projection.view.scope !== snapshot.scope) {
          this.#pending = [];
          this.#text = new LoopText();
        }
        this.#projection = new LoopProjection(snapshot);
        this.#text.seed(this.#projection.view, this.emit);
      }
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
    } catch (error) {
      if (error instanceof LoopRequestError && [401, 403, 404, 410].includes(error.status)) {
        this.#projection = undefined;
        this.#text = new LoopText();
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
  #notify() {
    for (const listener of this.#listeners) listener();
  }
}
