/**
 * Times the statements of a database connection, for pool metrics and the slow query log.
 * Kept free of driver imports so any pool of either driver can use it.
 */
import { AsyncResource } from 'node:async_hooks';

/** How a statement ended: a result (`ok`) or an error from the server or the connection. */
export type QueryOutcome = 'error' | 'ok';

type Callback = (...args: unknown[]) => void;

/** A connection as pg-pool hands it out; only `query` is wrapped. */
export interface MeasurableClient {
  query: (...args: unknown[]) => unknown;
}

export const secondsSince = (start: number) => (performance.now() - start) / 1000;

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as PromiseLike<unknown> | null)?.then === 'function';

/** Runs on every checkout and statement: a failing observer must never break or leak either. */
export const safely = (observe: () => void) => {
  try {
    observe();
  } catch {
    // A third-party observer error can include a statement or request credentials.
    // Diagnostics must also be safe when the log sink itself is unavailable.
    try {
      console.error('[dbQueryTiming] observer failed');
    } catch {
      // Never interrupt the checkout, query or its release.
    }
  }
};

/**
 * Times every statement on one connection, from the call until its callback or promise settles.
 * pg-pool's `pool.query()` checks out a connection and runs this same `query()`, so wrapping the
 * connection alone counts each statement once, inside a transaction or not. A submittable
 * (cursor, stream) returns neither and is not timed.
 */
export const measureQueries = (
  client: MeasurableClient,
  observe: (outcome: QueryOutcome, seconds: number, query: unknown) => void,
): MeasurableClient => {
  const query = client.query;
  client.query = function (this: unknown, ...args: unknown[]) {
    const start = performance.now();
    const settle = (error: unknown) =>
      safely(() => observe(error ? 'error' : 'ok', secondsSince(start), args[0]));
    const last = args.length - 1;
    const callback = args[last];
    if (typeof callback === 'function') {
      // The driver calls back from the connection's async context; observe in the caller's, so an
      // observer reading AsyncLocalStorage (the agent step phase) sees who issued the statement.
      const done = AsyncResource.bind(settle);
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
        settle(undefined);
        return value;
      },
      (error: unknown) => {
        settle(true);
        throw error;
      },
    );
  };
  return client;
};
