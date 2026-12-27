import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

/**
 * Evaluates every route module before the server listens, so no request waits for a module graph
 * to load. A module that throws fails the start: the Pod never becomes ready and the rollout keeps
 * the previous version, instead of serving a route that stays broken for the life of the process.
 */
export const loadRouteModules = async (loaders: Record<string, () => Promise<unknown>>) => {
  const startedAt = performance.now();
  for (const [route, load] of Object.entries(loaders)) {
    try {
      await load();
    } catch (error) {
      throw new Error(`[startup] ${route} failed to load`, { cause: error });
    }
  }
  const durationMs = Math.round(performance.now() - startedAt);
  console.info(`[startup] loaded ${Object.keys(loaders).length} route modules in ${durationMs} ms`);
};

/**
 * Evaluating every route module at start allocates about 700 MB, and V8 collects it a few seconds
 * later in pauses of up to 0.7 s at the Pod's CPU share: after readiness, with traffic. Collect it
 * before the Pod reports started instead. `gc()` exists only with `--expose-gc`; setting the flag
 * at runtime installs it in contexts created afterwards.
 */
export const collectGarbage = () => {
  setFlagsFromString('--expose-gc');
  (runInNewContext('gc') as () => void)();
};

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
