/**
 * Times the statements of a database connection, for pool metrics and the slow query log.
 * Kept free of driver imports so any pool of either driver can use it.
 */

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
  } catch (error) {
    console.error('[dbQueryTiming] observer failed:', (error as Error)?.message ?? error);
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
    const done = (error: unknown) =>
      safely(() => observe(error ? 'error' : 'ok', secondsSince(start), args[0]));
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
