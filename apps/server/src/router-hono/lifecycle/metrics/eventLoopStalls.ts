/**
 * Event loop stalls, as lobe-ops measures them (`src/server/observability/eventLoopLag.ts`): how
 * late a timer due every `sampleIntervalMs` actually runs.
 *
 * @prometheus-io/client's default `nodejs_eventloop_lag_*` gauges cover the percentiles but reset on every
 * scrape, and one synchronous stretch of a few seconds is a single sample that percentiles hide.
 * These cover that:
 * - `recentMaxSeconds`: the max of the last complete window and the current one, i.e. of the last
 *   `windowMs`–`2 × windowMs`. Windows rotate on their own timer, never on a scrape, so scraping
 *   more often than every `windowMs` never misses a stall and several scrapers see the same value.
 * - `stalls` / `stallSeconds`: cumulative count and total length of samples at or above
 *   `stallThresholdMs`, each also logged at warn with the requests in flight when it was seen, the
 *   CPU time all its threads used meanwhile and its heap. Those narrow the cause down: a heap near
 *   its limit points at garbage collection, CPU close to the blocked time at a synchronous
 *   computation, and little CPU at a throttled process or a synchronous wait.
 */
import { getHeapStatistics } from 'node:v8';

export const DEFAULT_SAMPLE_INTERVAL_MS = 10;
export const DEFAULT_WINDOW_MS = 30_000;
export const DEFAULT_STALL_THRESHOLD_MS = 500;
/** Shorter lag is the timer's own jitter, which would add up over a long request. */
const BLOCKED_MIN_MS = 50;

export interface StallClock {
  clearTimeout: (handle: unknown) => void;
  /** Monotonic milliseconds. */
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
}

/** The process readings behind the CPU and heap part of the stall log line. */
export interface ProcessUsage {
  /** CPU time used so far by every thread of the process, in ms. Read on every sample. */
  cpuMs: () => number;
  /** Heap in use and its limit, in bytes. Read only when a stall is logged. */
  heap: () => { limit: number; used: number };
}

export interface EventLoopStallsOptions {
  /**
   * Agent step phases that ran during the stall (running now or ended at or after `sinceMs`, on
   * the clock's milliseconds), for the stall log line.
   */
  agentPhases?: (sinceMs: number) => string[];
  clock?: StallClock;
  /** Requests open right now, for the stall log line. */
  inFlight?: () => string[];
  sampleIntervalMs?: number;
  stallThresholdMs?: number;
  usage?: ProcessUsage;
  warn: (message: string) => void;
  windowMs?: number;
}

const systemClock: StallClock = {
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  now: () => performance.now(),
  setTimeout: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    // Sampling never keeps a finished process alive.
    timer.unref();
    return timer;
  },
};

const processUsage: ProcessUsage = {
  cpuMs: () => {
    const { system, user } = process.cpuUsage();
    return (system + user) / 1000;
  },
  heap: () => {
    const { heap_size_limit: limit, used_heap_size: used } = getHeapStatistics();
    return { limit, used };
  },
};

const toMb = (bytes: number) => Math.round(bytes / 1024 / 1024);

/** Milliseconds to seconds, kept to microseconds: finer digits are timer noise. */
const toSeconds = (ms: number) => Math.round(ms * 1000) / 1e6;

export const createEventLoopStalls = ({
  agentPhases,
  clock = systemClock,
  inFlight,
  sampleIntervalMs = DEFAULT_SAMPLE_INTERVAL_MS,
  stallThresholdMs = DEFAULT_STALL_THRESHOLD_MS,
  usage = processUsage,
  warn,
  windowMs = DEFAULT_WINDOW_MS,
}: EventLoopStallsOptions) => {
  let currentMaxMs = 0;
  let previousMaxMs = 0;
  let windowStartedAt = 0;
  let expectedAt = 0;
  let cpuAtSchedule = 0;
  let timer: unknown;
  let running = false;
  let stalls = 0;
  let stallMs = 0;
  let blockedMs = 0;

  const openRequests = () => {
    try {
      return inFlight?.() ?? [];
    } catch {
      return [];
    }
  };

  const phasesSince = (sinceMs: number) => {
    try {
      return agentPhases?.(sinceMs) ?? [];
    } catch {
      return [];
    }
  };

  const usageSince = (cpuBefore: number) => {
    try {
      const { limit, used } = usage.heap();
      const cpuMs = Math.round(usage.cpuMs() - cpuBefore);
      return `; cpu ${cpuMs} ms, heap ${toMb(used)}/${toMb(limit)} MB`;
    } catch {
      return '';
    }
  };

  const schedule = () => {
    cpuAtSchedule = usage.cpuMs();
    expectedAt = clock.now() + sampleIntervalMs;
    timer = clock.setTimeout(sample, sampleIntervalMs);
  };

  function sample() {
    const now = clock.now();
    const lagMs = Math.max(0, now - expectedAt);
    if (lagMs > currentMaxMs) currentMaxMs = lagMs;
    if (lagMs >= BLOCKED_MIN_MS) blockedMs += lagMs;
    if (lagMs >= stallThresholdMs) {
      stalls += 1;
      stallMs += lagMs;
      const open = openRequests();
      // The loop was blocked from about the previous due time until now.
      const phases = phasesSince(expectedAt - sampleIntervalMs);
      warn(
        `[metrics] event loop blocked for ${Math.round(lagMs)} ms (threshold ` +
          `${stallThresholdMs} ms); in flight: ${open.length ? open.join(', ') : 'none'}` +
          usageSince(cpuAtSchedule) +
          (phases.length ? `; agent phases: ${phases.join(', ')}` : ''),
      );
    }
    if (now - windowStartedAt >= windowMs) {
      previousMaxMs = currentMaxMs;
      currentMaxMs = 0;
      windowStartedAt = now;
    }
    if (running) schedule();
  }

  return {
    /**
     * Total time the loop was blocked, including a stretch that just ended and whose late sample
     * has not run yet.
     */
    blockedMs: () => {
      const overdueMs = running ? clock.now() - expectedAt : 0;
      return blockedMs + (overdueMs >= BLOCKED_MIN_MS ? overdueMs : 0);
    },
    snapshot: () => ({
      recentMaxSeconds: toSeconds(Math.max(previousMaxMs, currentMaxMs)),
      stallSeconds: toSeconds(stallMs),
      stalls,
      stallThresholdSeconds: stallThresholdMs / 1000,
    }),
    start() {
      if (running) return;
      running = true;
      windowStartedAt = clock.now();
      schedule();
    },
    stop() {
      running = false;
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
    },
    windowMs,
  };
};

export type EventLoopStalls = ReturnType<typeof createEventLoopStalls>;
