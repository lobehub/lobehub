/**
 * Error handling for runtime Postgres pools: node-postgres `pg.Pool` and the
 * `@neondatabase/serverless` Pool, which ships the same pg-pool port.
 *
 * The server side can close a pooled connection at any time: PgBouncer or
 * another proxy restarts, fails over or drops the TCP connection. pg reports
 * that on two paths, and an `'error'` event without a listener is thrown as an
 * uncaughtException that kills the process:
 *
 * - Idle connection: pg-pool's idle listener removes it from the pool, then
 *   emits `'error'` on the pool.
 * - Checked-out connection (`pool.connect()`, which drizzle's
 *   `db.transaction()` uses): pg-pool removes its idle listener on checkout,
 *   so the client emits `'error'` with no listener of its own. pg rejects the
 *   pending query separately.
 *
 * A checked-out connection that dies also stays counted in the pool until the
 * borrower releases it, and drizzle does not always do so: its `transaction()`
 * runs BEGIN before its try/finally, so a BEGIN that the server cuts (what
 * PgBouncer does to new statements while it shuts down) leaks the slot for
 * good, and `pool.end()` never resolves. The connection is therefore released
 * with its error, which removes it from the pool, as soon as it fails; the
 * borrower's own later `release()` becomes a no-op instead of a double-release
 * error.
 *
 * Kept free of driver imports so any pool of either driver can use it.
 */

type ErrorListener = (error: unknown) => void;

export interface ObservablePoolClient {
  on: (event: 'error', listener: ErrorListener) => unknown;
  release?: (error?: Error | boolean) => void;
}

export interface ObservablePool {
  on: {
    (event: 'acquire' | 'connect', listener: (client: ObservablePoolClient) => void): unknown;
    (event: 'error', listener: ErrorListener): unknown;
    (event: 'release', listener: (error: unknown, client: ObservablePoolClient) => void): unknown;
  };
}

const MAX_CAUSE_DEPTH = 10;

export interface PoolErrorSummary {
  cause?: Array<{ code?: string; message: string }>;
  code?: string;
  message: string;
  stack?: string;
}

const codeOf = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};

const messageOf = (error: unknown) => {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : String(error);
};

/**
 * The fields of a pool error that are safe to log: message, code and stack,
 * and the message and code of each error in its `cause` chain. The error
 * object itself is never logged: pg-pool attaches the failed client to an idle
 * connection's error as `err.client`, and the client's `config` holds the
 * connection string, password included.
 */
export const summarizePoolError = (error: unknown): PoolErrorSummary => {
  const summary: PoolErrorSummary = { message: messageOf(error) };
  const code = codeOf(error);
  if (code) summary.code = code;
  if (error instanceof Error && error.stack) summary.stack = error.stack;

  const cause: NonNullable<PoolErrorSummary['cause']> = [];
  const seen = new Set<unknown>([error]);
  let current = (error as { cause?: unknown } | null)?.cause;
  while (current !== undefined && current !== null && !seen.has(current)) {
    if (cause.length >= MAX_CAUSE_DEPTH) break;
    seen.add(current);
    const causeCode = codeOf(current);
    cause.push(
      causeCode
        ? { code: causeCode, message: messageOf(current) }
        : { message: messageOf(current) },
    );
    current = (current as { cause?: unknown }).cause;
  }
  if (cause.length > 0) summary.cause = cause;
  return summary;
};

/**
 * Log connection errors of `pool` under `poolName` instead of letting them
 * become uncaught exceptions, and remove a checked-out connection from the
 * pool as soon as it fails. Call it once, right after creating the pool.
 */
export const observePoolErrors = (pool: ObservablePool, poolName: string): void => {
  // An idle connection's error reaches the connection listener first and the
  // pool listener right after; log it once.
  const logged = new WeakSet<object>();

  const log = (error: unknown) => {
    if (typeof error === 'object' && error !== null) {
      if (logged.has(error)) return;
      logged.add(error);
    }
    console.error(
      `[db-pool:${poolName}] connection error, connection discarded:`,
      summarizePoolError(error),
    );
  };

  // pg-pool assigns `client.release` on every checkout, after 'acquire', and
  // emits 'release' when that function runs; an idle connection's
  // `client.release` is the already-used one from its last checkout.
  const checkedOut = new WeakSet<ObservablePoolClient>();
  pool.on('acquire', (client) => checkedOut.add(client));
  pool.on('release', (_error, client) => checkedOut.delete(client));

  const removeFromPool = (client: ObservablePoolClient, error: unknown) => {
    const release = client.release;
    if (!checkedOut.has(client) || typeof release !== 'function') return;
    client.release = () => {};
    release(error instanceof Error ? error : new Error(String(error)));
  };

  pool.on('error', log);
  pool.on('connect', (client) => {
    client.on('error', (error) => {
      log(error);
      removeFromPool(client, error);
    });
  });
};
