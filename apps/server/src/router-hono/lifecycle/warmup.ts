/**
 * Loads the application's route modules before a Kubernetes Pod reports ready.
 *
 * File routes are imported lazily, on the first request to each of them. In a long-lived Pod one
 * process serves every route, so each route's first request would stall everything in flight on
 * the Pod while its module graph evaluates. `warmUpRoutes()` loads them up front, before
 * `/readyz` returns 200, yielding to the event loop between routes so the probes keep answering.
 *
 * A module that throws while it is evaluated stays failed for the life of the process, with or
 * without the warm-up; the warm-up only moves that first evaluation to the Pod's start and logs
 * it with its stack. A route that has not settled after `entryTimeoutMs` is logged and left
 * behind, so one stuck top-level await cannot hold readiness back.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

const LOG_PREFIX = '[warmup]';

export interface WarmUpLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
}

export interface WarmUpOptions {
  collectGarbage?: () => void;
  entryTimeoutMs?: number;
  logger?: WarmUpLogger;
  yieldToEventLoop?: () => Promise<void>;
}

export interface WarmUpResult {
  durationMs: number;
  failed: string[];
  loaded: number;
}

export const DEFAULT_ENTRY_TIMEOUT_MS = 30_000;

const setImmediateTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

const settleWithin = async <T>(load: () => Promise<T> | T, ms: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`did not settle within ${ms} ms`)), ms);
    timer.unref();
  });
  try {
    return await Promise.race([Promise.resolve().then(load), deadline]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The warm-up allocates the heap of every route at once (about 700 MB), and V8 collects it a few
 * seconds later in pauses of up to 0.7 s at the Pod's CPU share: after readiness, with traffic.
 * Collect it now instead. `gc()` exists only with `--expose-gc`; setting the flag at runtime
 * installs it in contexts created afterwards.
 */
export const collectGarbage = () => {
  setFlagsFromString('--expose-gc');
  (runInNewContext('gc') as () => void)();
};

const describeError = (error: unknown) =>
  error instanceof Error ? (error.stack ?? error.message) : String(error);

export async function warmUpRoutes(
  loaders: Record<string, () => Promise<unknown>>,
  options: WarmUpOptions = {},
): Promise<WarmUpResult> {
  const logger = options.logger ?? console;
  const yieldToEventLoop = options.yieldToEventLoop ?? setImmediateTurn;
  const entryTimeoutMs = options.entryTimeoutMs ?? DEFAULT_ENTRY_TIMEOUT_MS;
  const startedAt = performance.now();
  const result: WarmUpResult = { durationMs: 0, failed: [], loaded: 0 };

  for (const [route, load] of Object.entries(loaders)) {
    try {
      await settleWithin(load, entryTimeoutMs);
      result.loaded += 1;
    } catch (error) {
      result.failed.push(route);
      logger.warn(`${LOG_PREFIX} ${route} failed to load: ${describeError(error)}`);
    }
    await yieldToEventLoop();
  }

  try {
    (options.collectGarbage ?? collectGarbage)();
  } catch (error) {
    logger.warn(`${LOG_PREFIX} garbage collection failed: ${describeError(error)}`);
  }
  result.durationMs = Math.round(performance.now() - startedAt);
  logger.info(
    `${LOG_PREFIX} loaded ${result.loaded} of ${Object.keys(loaders).length} routes in ` +
      `${result.durationMs} ms` +
      (result.failed.length > 0 ? `; ${result.failed.length} failed` : ''),
  );
  return result;
}

export interface EventLoopIdleOptions {
  /** A timer this late or later counts as busy. */
  maxLagMs?: number;
  now?: () => number;
  /** How long the loop must stay responsive in a row. */
  quietMs?: number;
  sampleIntervalMs?: number;
  /** Gives up waiting after this long; resolves `false`. */
  timeoutMs?: number;
}

/**
 * Resolves `true` once timers have run on time (within `maxLagMs`) for `quietMs` in a row, or
 * `false` after `timeoutMs` if the loop never settles, so a busy Pod still becomes ready.
 */
export function waitForEventLoopIdle({
  maxLagMs = 50,
  now = () => performance.now(),
  quietMs = 500,
  sampleIntervalMs = 10,
  timeoutMs = 120_000,
}: EventLoopIdleOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const startedAt = now();
    let quietSince = startedAt;
    let expectedAt = startedAt + sampleIntervalMs;
    const sample = () => {
      const at = now();
      if (at - expectedAt > maxLagMs) quietSince = at;
      if (at - quietSince >= quietMs) return resolve(true);
      if (at - startedAt >= timeoutMs) return resolve(false);
      expectedAt = at + sampleIntervalMs;
      setTimeout(sample, sampleIntervalMs).unref();
    };
    setTimeout(sample, sampleIntervalMs).unref();
  });
}
