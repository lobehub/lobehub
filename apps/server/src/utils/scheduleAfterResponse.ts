import { AsyncLocalStorage } from 'node:async_hooks';

import debug from 'debug';

import {
  afterResponse,
  besideResponse,
  captureAfterTaskOrigin,
  reportAfterTaskFailure,
} from './requestScope';

const log = debug('lobe-server:schedule-after-response');

export type ScheduleAfterResponseWork = () => Promise<unknown> | unknown;

const runWork = async (work: ScheduleAfterResponseWork, origin: Error) => {
  try {
    await work();
  } catch (error) {
    reportAfterTaskFailure(error, origin);
  }
};

/**
 * Hand work to the host so it runs after the HTTP response is sent. Falls back
 * to running it immediately when there is no host that supports this.
 */
const scheduleOnHost = (work: () => Promise<void>, origin: Error): void => {
  afterResponse(work, origin);
};

/**
 * Keep the host process alive until `promise` settles, independently of the
 * HTTP connection that started it.
 *
 * A request handler normally lives exactly as long as its connection: a server
 * that drains on shutdown waits for open connections, then for `after()`
 * work, then exits. A handler that keeps running after its client went away
 * (a proxy timed the request out) is neither, so the drain would exit under
 * it. Registering it with the host's `waitUntil` (`after()` with a promise)
 * makes the drain wait for it as well. Does not change what the promise
 * resolves to, and does nothing where no host supports it.
 */
export const holdUntilSettled = (promise: Promise<unknown>): void => {
  const settled = promise.then(
    () => undefined,
    () => undefined,
  );

  afterResponse(settled, captureAfterTaskOrigin(holdUntilSettled));
};

interface ScheduledWorkScope {
  pending: Set<Promise<void>>;
}

const scopeStorage = new AsyncLocalStorage<ScheduledWorkScope>();
const longWork = new AsyncLocalStorage<true>();

/**
 * Says that `fn` goes on for long after what it starts, as the step loop of the
 * previous engine and an advance of a goal do. Only matters to work that asks
 * for it, see {@link afterUnscoped}. What the request does besides `fn`, before
 * or after it, is not concerned.
 */
export const runAsLongWork = <T>(fn: () => T): T => longWork.run(true, fn);

const heldStarts = new AsyncLocalStorage<(() => void)[]>();

/**
 * Keeps what starts early within `fn` until `fn` is over. For a piece of long
 * work that starts something and then writes down what it started: that must be
 * there before what it started can end.
 */
export const startEarlyAfter = async <T>(fn: () => Promise<T>): Promise<T> => {
  if (heldStarts.getStore()) return fn();
  const held: (() => void)[] = [];
  try {
    return await heldStarts.run(held, fn);
  } finally {
    for (const start of held) start();
  }
};

const drain = async (scope: ScheduledWorkScope) => {
  // Loop, because finished work may have scheduled more.
  while (scope.pending.size > 0) {
    await Promise.allSettled(scope.pending);
  }
};

/**
 * Like {@link after}, but never captured by a step's scheduled-work scope.
 *
 * Inside the inline step loop (`runStep`), `after()` work is collected and
 * flushed at every step boundary with a short budget, because settlement
 * there must land before the next step reserves again. Work that is neither
 * part of the step's settlement nor bounded — a background rescan that may
 * take tens of seconds — would stall that flush and push the continuation
 * back onto the queue. Hand such work straight to the host instead: it still
 * runs after the response, just not on the step's clock.
 *
 * That response can be minutes away: the step loop answers once for many steps.
 * With `startEarly`, work that somebody waits for does not wait for it inside
 * {@link runAsLongWork}. It starts at once, or at the end of
 * {@link startEarlyAfter}. No step boundary waits for it, and the host still
 * does at shutdown. Everywhere else it runs after the response
 * all the same.
 */
export const afterUnscoped = (
  work: ScheduleAfterResponseWork,
  { startEarly = false }: { startEarly?: boolean } = {},
): void => {
  const origin = captureAfterTaskOrigin(afterUnscoped);
  const run = () => runWork(work, origin);

  if (!startEarly || !longWork.getStore()) return scheduleOnHost(run, origin);
  const start = () =>
    heldStarts.exit(() =>
      longWork.exit(() => scopeStorage.exit(() => besideResponse(run, origin))),
    );
  const held = heldStarts.getStore();
  if (held) held.push(start);
  else start();
};

export const after = (work: ScheduleAfterResponseWork): void => {
  const origin = captureAfterTaskOrigin(after);
  const scope = scopeStorage.getStore();

  if (scope) {
    const task = runWork(work, origin);
    scope.pending.add(task);
    void task.finally(() => scope.pending.delete(task));
    return;
  }

  scheduleOnHost(() => runWork(work, origin), origin);
};

/**
 * Run `fn` so that work it defers with {@link after} starts immediately and can
 * be awaited with {@link flushScheduledWork}, instead of waiting for the HTTP
 * response.
 *
 * Use when:
 * - One request performs several independent units of work back to back, and
 *   what one unit defers must be done before the next unit starts — e.g. the
 *   agent step loop, where each step's budget settlement has to release its
 *   hold before the next step reserves again.
 *
 * Deferred work is only captured while the async context propagates from
 * `fn`. Anything scheduled outside it keeps the ordinary post-response
 * behaviour. Node binds that context where a stream is created, so work
 * deferred from a stream callback (for example a model response's `onFinal`)
 * is captured only when the stream itself is created inside the scope. Work still running when `fn` settles is handed to the host, so
 * returning from the scope never waits for it.
 */
export const runWithScheduledWorkScope = async <T>(fn: () => Promise<T>): Promise<T> => {
  const scope: ScheduledWorkScope = { pending: new Set() };

  try {
    return await scopeStorage.run(scope, fn);
  } finally {
    if (scope.pending.size > 0) {
      scheduleOnHost(() => drain(scope), captureAfterTaskOrigin(runWithScheduledWorkScope));
    }
  }
};

/**
 * Wait for work deferred inside the current {@link runWithScheduledWorkScope}.
 * A no-op outside a scope.
 *
 * With `timeoutMs`, stops waiting after that long and lets the remaining work
 * keep running, so one stuck telemetry call cannot stall the caller.
 *
 * Resolves `true` when nothing is left pending, and `false` when it gave up at
 * the timeout. Callers that need the work done before they continue must treat
 * `false` as "not settled": the captured set does not tell telemetry apart from
 * work that has to finish, such as releasing a budget hold.
 */
export const flushScheduledWork = async ({
  timeoutMs,
}: { timeoutMs?: number } = {}): Promise<boolean> => {
  const scope = scopeStorage.getStore();
  if (!scope || scope.pending.size === 0) return true;

  const drained = drain(scope);
  if (timeoutMs === undefined) {
    await drained;
    return true;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });

  const outcome = await Promise.race([drained.then(() => 'drained' as const), timedOut]);
  clearTimeout(timer);

  if (outcome === 'timeout') {
    log('Stopped waiting for %d scheduled task(s) after %dms', scope.pending.size, timeoutMs);
    return false;
  }

  return true;
};
