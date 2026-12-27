import { AsyncResource } from 'node:async_hooks';

import type { MeasurableClient, QueryOutcome } from './queryTiming';
import { measureQueries, safely, secondsSince } from './queryTiming';

export type { QueryOutcome } from './queryTiming';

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

export interface PoolMetricsObservers {
  acquire: (pool: string, outcome: AcquireOutcome, seconds: number) => void;
  query: (pool: string, outcome: QueryOutcome, seconds: number) => void;
}

type Callback = (...args: unknown[]) => void;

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
  /** Hear the same timings next to `observers`, each in the async context of the caller. */
  listeners?: Set<PoolMetricsObservers>;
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

/**
 * Turns registration on and also sends the timings to `observers`, next to the endpoint's own.
 * Returns a function that stops it.
 */
export const observePools = (observers: PoolMetricsObservers) => {
  const listeners = (enablePoolMetrics().listeners ??= new Set());
  listeners.add(observers);
  return () => void listeners.delete(observers);
};

/** The registered pools, or none when metrics are off. */
export const getRegisteredPools = (): readonly PoolMetricsEntry[] =>
  (globalThis as RegistryGlobal)[REGISTRY_KEY]?.entries ?? [];

const isAcquireTimeout = (error: unknown) =>
  error instanceof Error && error.message === POOL_ACQUIRE_TIMEOUT_MESSAGE;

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
    const seconds = secondsSince(start);
    safely(() => registry.observers?.acquire(name, outcome, seconds));
    registry.listeners?.forEach((to) => safely(() => to.acquire(name, outcome, seconds)));
  };

  const connect = pool.connect;
  // pg-pool's own `query()` checks out through `this.connect`, so this sees those waits too.
  pool.connect = function (this: MeasurablePool, callback?: Callback) {
    const start = performance.now();
    if (typeof callback === 'function') {
      // pg-pool hands a freed connection to a waiting checkout from the releasing caller's async
      // context. Run the callback (and `pool.query()`'s statement inside it) in this caller's.
      const resume = AsyncResource.bind((error: unknown, ...rest: unknown[]) => {
        settle(start, error);
        callback(error, ...rest);
      });
      return connect.call(this, resume);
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
    measureQueries(client, (outcome, seconds) => {
      registry.listeners?.forEach((to) => safely(() => to.query(name, outcome, seconds)));
      registry.observers?.query(name, outcome, seconds);
    }),
  );
  registry.entries.push(entry);
};
