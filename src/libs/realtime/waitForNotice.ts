import type { RealtimeEvent, RealtimeStatus, RealtimeTopic } from './hub';
import { liveRefreshInterval, REALTIME_SAFETY_REFRESH_MS, RUN_LIVE_REFRESH_MS } from './policy';

export interface WaitForNoticeOptions {
  /** Wait this long while push does not cover `topics` (ms). */
  fallbackMs: number;
  /** Wait this long while push is live (ms). Default: the run or the plain safety net. */
  liveMs?: number;
  /** Aborting ends the wait at once (it resolves; the caller checks why). */
  signal?: AbortSignal;
  /** Notices that end the wait early. */
  topics: readonly RealtimeTopic[];
}

interface NoticeDeps {
  getStatus: (topics: readonly RealtimeTopic[]) => RealtimeStatus;
  subscribe: (topic: RealtimeTopic, handler: (event: RealtimeEvent) => void) => () => void;
  subscribeStatus: (topics: readonly RealtimeTopic[], listener: () => void) => () => void;
}

/**
 * The sleep between two reads of a loop that keeps its own state (an executor's per-task
 * trackers, its cancel and timeout checks): resolve on the next notice of `topics`, after the
 * fallback interval (relaxed while push is live), or on abort, whichever comes first. A loop whose
 * whole state is one read uses `waitForChange` instead.
 */
export const createWaitForNotice =
  ({ getStatus, subscribe, subscribeStatus }: NoticeDeps) =>
  ({ fallbackMs, liveMs, signal, topics }: WaitForNoticeOptions): Promise<void> =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();

      const safetyMs =
        liveMs ??
        (topics.some((topic) => topic.kind === 'operation')
          ? RUN_LIVE_REFRESH_MS
          : REALTIME_SAFETY_REFRESH_MS);
      const startedAt = Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unsubscribers: Array<() => void> = [];

      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        unsubscribers.forEach((off) => off());
        unsubscribers = [];
        resolve();
      };
      // Push going down shortens the wait at once; time already waited counts.
      const schedule = () => {
        clearTimeout(timer);
        const interval = liveRefreshInterval(getStatus(topics), fallbackMs, safetyMs);
        timer = setTimeout(done, Math.max(0, interval - (Date.now() - startedAt)));
      };

      signal?.addEventListener('abort', done, { once: true });
      unsubscribers = [
        ...topics.map((topic) => subscribe(topic, done)),
        subscribeStatus(topics, schedule),
      ];
      schedule();
    });
