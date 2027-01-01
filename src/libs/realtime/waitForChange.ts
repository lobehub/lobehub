import type { RealtimeEvent, RealtimeStatus, RealtimeTopic } from './hub';
import { liveRefreshInterval, REALTIME_SAFETY_REFRESH_MS, RUN_LIVE_REFRESH_MS } from './policy';

export interface WaitForChangeOptions<T> {
  /** Reads the state; a result other than `undefined` ends the wait with it. */
  check: () => Promise<T | undefined>;
  /** Check interval while push does not cover `topics` (ms). */
  fallbackMs: number;
  /** Check interval while push is live (ms). Default: the run or the plain safety net. */
  liveMs?: number;
  signal?: AbortSignal;
  /** Reject after this long (ms). */
  timeoutMs: number;
  /** Notices that may mean `check` has a result now. */
  topics: readonly RealtimeTopic[];
}

interface WaitDeps {
  getStatus: (topics: readonly RealtimeTopic[]) => RealtimeStatus;
  subscribe: (topic: RealtimeTopic, handler: (event: RealtimeEvent) => void) => () => void;
  subscribeStatus: (topics: readonly RealtimeTopic[], listener: () => void) => () => void;
}

export class WaitForChangeTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`waitForChange timed out after ${timeoutMs}ms`);
    this.name = 'WaitForChangeTimeoutError';
  }
}

const abortError = () => new DOMException('waitForChange was aborted', 'AbortError');

/**
 * The non-React form of a live view, for loops that wait on server state (an executor waiting
 * for a sub-agent to finish): run `check` now, again on every notice of `topics`, and at the
 * fallback interval (relaxed while push is live), until it returns a result. Checks never overlap;
 * notices during one fold into a single rerun. A rejecting `check` rejects the wait.
 */
export const createWaitForChange =
  ({ getStatus, subscribe, subscribeStatus }: WaitDeps) =>
  <T>({
    check,
    fallbackMs,
    liveMs,
    signal,
    timeoutMs,
    topics,
  }: WaitForChangeOptions<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());

      const safetyMs =
        liveMs ??
        (topics.some((topic) => topic.kind === 'operation')
          ? RUN_LIVE_REFRESH_MS
          : REALTIME_SAFETY_REFRESH_MS);
      let settled = false;
      let running = false;
      let again = false;
      let tick: ReturnType<typeof setTimeout> | undefined;
      let unsubscribers: Array<() => void> = [];

      const finish = (settle: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(tick);
        clearTimeout(deadline);
        signal?.removeEventListener('abort', onAbort);
        unsubscribers.forEach((off) => off());
        unsubscribers = [];
        settle();
      };

      const schedule = () => {
        clearTimeout(tick);
        tick = setTimeout(run, liveRefreshInterval(getStatus(topics), fallbackMs, safetyMs));
      };

      const run = () => {
        if (settled) return;
        if (running) {
          again = true;
          return;
        }
        running = true;
        clearTimeout(tick);
        check().then(
          (result) => {
            running = false;
            if (settled) return;
            if (result !== undefined) return finish(() => resolve(result));
            if (again) {
              again = false;
              return run();
            }
            schedule();
          },
          (error) => {
            running = false;
            finish(() => reject(error));
          },
        );
      };

      const onAbort = () => finish(() => reject(abortError()));
      signal?.addEventListener('abort', onAbort, { once: true });
      const deadline = setTimeout(
        () => finish(() => reject(new WaitForChangeTimeoutError(timeoutMs))),
        timeoutMs,
      );

      // Listen before the first read, so a notice that lands during it is not lost.
      unsubscribers = [
        ...topics.map((topic) => subscribe(topic, run)),
        // Push going down (or up) changes the interval at once, not after the pending tick.
        subscribeStatus(topics, () => {
          if (!running && !settled) schedule();
        }),
      ];
      run();
    });
