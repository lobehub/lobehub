import { fromBinary, toBinary } from '@bufbuild/protobuf';
import { type ExecuteToolEvent, ExecuteToolEventSchema } from '@lobechat/proto/agent-runtime/host';

import type { HostKey, HostStore } from '@/server/services/redis/agentRuntimeHost';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

export const pollMs = 500;
/** `setTimeout` fires at once for anything longer. */
const maxTimerMs = 2_147_483_647;

/** Replies stay readable this long, for a request sent again. */
export const replyTtlMs = 60 * 60_000;

export const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, Math.min(Math.max(0, ms), maxTimerMs));
    signal?.addEventListener('abort', done, { once: true });
  });

const replyKey = (id: string, index: number): HostKey => `tool:reply:${id}:${index}`;
const answerKey = (id: string, index: number): HostKey => `tool:answer:${id}:${index}`;

/**
 * What stays of an answer that reached its call. A request sent again hears by it that the call
 * goes on. An answer without it was not taken yet, however often it was sent.
 */
const taken = 'taken';
const takenTtlMs = 24 * 60 * 60_000;

/** An answer on its way to the process that holds the connection. */
export interface OpenAnswer {
  /** Undefined when the user never answered. */
  answers?: Record<string, unknown>;
  /** The new limit of the call. 0 means none. */
  deadlineMs: number;
}

class DeadlineExceeded extends Error {}

/** The tool ran out of time. Nobody asked it to stop. */
export const isOverdue = (signal: AbortSignal) => signal.reason instanceof DeadlineExceeded;

/**
 * One running call. It outlives the request that started it: streams come and
 * go, and only `cancel` and the deadline end it early. A call gives one reply,
 * or several when an MCP server asks something while its connection is open.
 */
export class ToolExecution {
  private readonly controller = new AbortController();
  private readonly delivered = new Set<number>();
  private readonly replies: ExecuteToolEvent[] = [];
  private streams = 0;
  private timer?: NodeJS.Timeout;
  private wake: (() => void)[] = [];

  constructor(
    readonly id: string,
    readonly turnId: string,
    readonly dispatchId: string,
    private readonly store: HostStore,
  ) {}

  /** What the tool sees. Never aborted by a lost connection. */
  get signal() {
    return this.controller.signal;
  }

  cancel(reason: string) {
    this.controller.abort(new Error(reason));
  }

  /** Replaces the limit. 0 means none. */
  limit(deadlineMs: number) {
    clearTimeout(this.timer);
    if (!deadlineMs) return;
    const left = Math.max(0, deadlineMs - Date.now());
    this.timer = setTimeout(
      () =>
        left > maxTimerMs
          ? this.limit(deadlineMs)
          : this.controller.abort(new DeadlineExceeded('Deadline exceeded')),
      Math.min(left, maxTimerMs),
    );
  }

  private notify() {
    for (const resolve of this.wake.splice(0)) resolve();
  }

  private changed() {
    return new Promise<void>((resolve) => {
      this.wake.push(resolve);
    });
  }

  attach() {
    this.streams += 1;
  }

  detach() {
    this.streams -= 1;
    this.notify();
  }

  /** A stream took this reply over. */
  taken(index: number) {
    this.delivered.add(index);
    this.notify();
  }

  /** Undefined when the wait ended before the reply. */
  async follow(index: number, stop: AbortSignal): Promise<ExecuteToolEvent | undefined> {
    const stopped = () => this.notify();
    stop.addEventListener('abort', stopped, { once: true });
    try {
      while (!this.replies[index] && !stop.aborted) await this.changed();
      return this.replies[index];
    } finally {
      stop.removeEventListener('abort', stopped);
    }
  }

  get nextReply() {
    return this.replies.length;
  }

  async reply(event: ExecuteToolEvent): Promise<number> {
    const index = this.replies.push(event) - 1;
    this.notify();
    await keepReply(this.store, this.id, index, event).catch((error) =>
      turnLog.error('Cannot keep a tool reply', { error }),
    );
    return index;
  }

  /** False when every stream ended without taking the reply. */
  async handedOver(index: number): Promise<boolean> {
    while (!this.delivered.has(index)) {
      if (!this.streams) return false;
      await this.changed();
    }
    return true;
  }

  /** Waits for the answer to a question asked over the open connection. */
  async answer(index: number, signal: AbortSignal): Promise<OpenAnswer | undefined> {
    const key = answerKey(this.id, index);
    let answer: string | null = null;
    while (!signal.aborted) {
      // The user may take hours, and Redis may fail for a moment meanwhile.
      try {
        answer ??= await this.store.get(key);
        if (answer !== null) {
          await this.store.set(key, taken, takenTtlMs);
          return JSON.parse(answer) as OpenAnswer;
        }
      } catch (error) {
        console.error('[GoAgentRuntime] Cannot read the answer of a user yet', error);
      }
      await wait(pollMs, signal);
    }
  }
}

/** A request sent again, to any replica, gets this instead of a second run. */
export async function keepReply(
  store: HostStore,
  id: string,
  index: number,
  event: ExecuteToolEvent,
) {
  const bytes = toBinary(ExecuteToolEventSchema, event);
  await store.set(replyKey(id, index), Buffer.from(bytes).toString('base64'), replyTtlMs);
}

export async function readReply(store: HostStore, id: string, index: number) {
  const reply = await store.get(replyKey(id, index));
  return reply === null
    ? undefined
    : fromBinary(ExecuteToolEventSchema, Buffer.from(reply, 'base64'));
}

/** False when no process took the answer in time. Doing it again changes nothing. */
export async function handAnswer(
  store: HostStore,
  id: string,
  index: number,
  answer: OpenAnswer,
  waitMs = 10_000,
): Promise<boolean> {
  const key = answerKey(id, index);
  await store.setNew(key, JSON.stringify(answer), replyTtlMs);
  for (const until = Date.now() + waitMs; Date.now() < until; await wait(pollMs))
    if ((await store.get(key)) === taken) return true;
  await store.delete(key);
  return false;
}
