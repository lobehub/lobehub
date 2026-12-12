/**
 * Process-wide list of database pools for a Prometheus-style metrics endpoint.
 *
 * Server code creates pools at module load, and Next can evaluate a module in more than one module
 * context, so the list lives on `globalThis`. It exists only once a metrics endpoint has turned
 * metrics on (`enablePoolMetrics()`); until then, as on any deployment without such an endpoint,
 * `registerPoolForMetrics()` does nothing and the pool is left untouched.
 *
 * Gauges read the pool's own counters at scrape time. Per checkout, a `connect()` wrapper times
 * the wait and counts checkouts that gave up waiting for a free connection; per statement, a
 * `query()` wrapper on each connection times it. Both hand their timings to the observers the
 * endpoint installs on the registry, which may live in another module context: the registry
 * object is the only thing the pools' modules and the endpoint share.
 *
 * Kept free of driver and metrics-library imports so any pool of either driver can use it.
 */

/** pg-pool's (and Neon's bundled copy's) error when `connectionTimeoutMillis` passes in the queue. */
export const POOL_ACQUIRE_TIMEOUT_MESSAGE = 'timeout exceeded when trying to connect';

/** The `pool` label of the main database pool (`DATABASE_URL`), created by `getDBInstance()`. */
export const MAIN_DB_POOL_NAME = 'app';

/**
 * How a checkout ended: it got a connection (`acquired`), gave up after `connectionTimeoutMillis`
 * in the queue (`timeout`, also counted by `acquireTimeouts`), or failed otherwise, such as a
 * refused, dropped or timed-out new connection (`error`).
 */
export type AcquireOutcome = 'acquired' | 'error' | 'timeout';

/** How a statement ended: a result (`ok`) or an error from the server or the connection. */
export type QueryOutcome = 'error' | 'ok';

export interface PoolMetricsObservers {
  acquire: (pool: string, outcome: AcquireOutcome, seconds: number) => void;
  query: (pool: string, outcome: QueryOutcome, seconds: number) => void;
}

type Callback = (...args: unknown[]) => void;

/** A connection as pg-pool hands it out; only `query` is wrapped. */
interface MeasurableClient {
  query: (...args: unknown[]) => unknown;
}

/** The parts of a `pg.Pool` / Neon `Pool` that metrics read. */
export interface MeasurablePool {
  connect: (callback?: Callback) => unknown;
  readonly idleCount: number;
  on?: (event: 'connect', listener: (client: MeasurableClient) => void) => unknown;
  options?: { max?: number };
  readonly totalCount: number;
  readonly waitingCount: number;
}

export interface PoolMetricsEntry {
  acquireTimeouts: number;
  name: string;
  pool: MeasurablePool;
}

interface PoolMetricsRegistry {
  entries: PoolMetricsEntry[];
  observers?: PoolMetricsObservers;
}

const REGISTRY_KEY = Symbol.for('lobehub.dbPoolMetrics');
type RegistryGlobal = typeof globalThis & { [REGISTRY_KEY]?: PoolMetricsRegistry };

/** pg and Neon both default to 10 connections when `max` is unset. */
export const DEFAULT_POOL_MAX = 10;

/**
 * Turns registration on for this process and, when given, sets where checkout and statement
 * timings go. Called by the server's metrics endpoint before route modules load.
 */
export const enablePoolMetrics = (observers?: PoolMetricsObservers): PoolMetricsRegistry => {
  const registry = ((globalThis as RegistryGlobal)[REGISTRY_KEY] ??= { entries: [] });
  if (observers) registry.observers = observers;
  return registry;
};

/** The registered pools, or none when metrics are off. */
export const getRegisteredPools = (): readonly PoolMetricsEntry[] =>
  (globalThis as RegistryGlobal)[REGISTRY_KEY]?.entries ?? [];

const isAcquireTimeout = (error: unknown) =>
  error instanceof Error && error.message === POOL_ACQUIRE_TIMEOUT_MESSAGE;

const secondsSince = (start: number) => (performance.now() - start) / 1000;

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as PromiseLike<unknown> | null)?.then === 'function';

/** Runs on every checkout and statement: a failing observer must never break or leak either. */
const safely = (observe: () => void) => {
  try {
    observe();
  } catch (error) {
    console.error('[poolMetrics] observer failed:', (error as Error)?.message ?? error);
  }
};

/**
 * Times every statement on one connection, from the call until its callback or promise settles.
 * pg-pool's `pool.query()` checks out a connection and runs this same `query()`, so wrapping the
 * connection alone counts each statement once, inside a transaction or not. A submittable
 * (cursor, stream) returns neither and is not timed.
 */
const measureQueries = (
  client: MeasurableClient,
  observe: (outcome: QueryOutcome, seconds: number) => void,
): MeasurableClient => {
  const query = client.query;
  client.query = function (this: unknown, ...args: unknown[]) {
    const start = performance.now();
    const done = (error: unknown) =>
      safely(() => observe(error ? 'error' : 'ok', secondsSince(start)));
    const last = args.length - 1;
    const callback = args[last];
    if (typeof callback === 'function') {
      args[last] = function (this: unknown, ...result: unknown[]) {
        done(result[0]);
        return (callback as Callback).apply(this, result);
      };
      return query.apply(this, args);
    }
    const result = query.apply(this, args);
    if (!isThenable(result)) return result;
    // Hand back a promise that settles the same way, so a rejection nobody awaits still surfaces
    // as an unhandled rejection; observing a branch of `result` would mark it handled.
    return result.then(
      (value) => {
        done(undefined);
        return value;
      },
      (error: unknown) => {
        done(true);
        throw error;
      },
    );
  };
  return client;
};

/**
 * Adds a pool under `name` (such as `MAIN_DB_POOL_NAME`). Several pools may share a name when a
 * module is evaluated more than once; metrics add them up.
 */
export const registerPoolForMetrics = (name: string, pool: MeasurablePool) => {
  const registry = (globalThis as RegistryGlobal)[REGISTRY_KEY];
  if (!registry || registry.entries.some((entry) => entry.pool === pool)) return;

  const entry: PoolMetricsEntry = { acquireTimeouts: 0, name, pool };
  const settle = (start: number, error: unknown) => {
    const outcome: AcquireOutcome = !error
      ? 'acquired'
      : isAcquireTimeout(error)
        ? 'timeout'
        : 'error';
    if (outcome === 'timeout') entry.acquireTimeouts += 1;
    safely(() => registry.observers?.acquire(name, outcome, secondsSince(start)));
  };

  const connect = pool.connect;
  // pg-pool's own `query()` checks out through `this.connect`, so this sees those waits too.
  pool.connect = function (this: MeasurablePool, callback?: Callback) {
    const start = performance.now();
    if (typeof callback === 'function') {
      return connect.call(this, (error, ...rest) => {
        settle(start, error);
        callback(error, ...rest);
      });
    }
    return (connect.call(this) as Promise<unknown>).then(
      (client) => {
        settle(start, undefined);
        return client;
      },
      (error: unknown) => {
        settle(start, error ?? new Error('pool checkout failed'));
        throw error;
      },
    );
  };

  // Each new physical connection, before pg-pool hands it to its first borrower. On a Neon pool a
  // 'connect' listener also turns off `neonConfig.poolQueryViaFetch`, which is unset everywhere.
  pool.on?.('connect', (client) =>
    measureQueries(client, (outcome, seconds) => registry.observers?.query(name, outcome, seconds)),
  );
  registry.entries.push(entry);
};
