/**
 * Retry for drizzle transactions that fail before their callback starts.
 *
 * When PgBouncer or another proxy in front of Postgres restarts, a client that
 * was still connected to it can have its next BEGIN rejected (`server shutting
 * down`) or its connection dropped. Nothing of the transaction ran yet: only
 * the pool checkout or BEGIN failed. Such a failure is safe to retry whatever
 * the callback does, because the callback never ran. The retry gets another
 * connection; a dead one is removed from the pool by `observePoolErrors`, so
 * the pool eventually opens a new connection to a live server.
 *
 * What decides is whether the callback started, not which statement failed:
 * once it started, a retry could repeat writes, so its errors are rethrown
 * unchanged. Only connection errors are retried. A pool that cannot hand out
 * or open a connection in time is not: it is full or cannot reach the server,
 * and another attempt only adds to the wait.
 *
 * Nested transactions (`tx.transaction`, savepoints) do not go through the
 * wrapper. Plain queries (`pool.query`) are not retried: a failure there does
 * not tell how far the statement got.
 *
 * Kept free of driver imports so any drizzle instance with a pool can use it.
 */

/** Attempts per transaction, the first one included. */
export const MAX_TRANSACTION_ATTEMPTS = 3;

const CONNECTION_ERROR_MESSAGES = [
  // PgBouncer, to clients that start a statement while it shuts down
  'server shutting down',
  // pg, when the socket closes under a client
  'Connection terminated',
  // pg, on a query sent to a client whose connection already failed
  'Client has encountered a connection error',
];

const CONNECTION_ERROR_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE']);

// admin_shutdown, crash_shutdown, cannot_connect_now; class 08 is connection_exception.
const SERVER_GONE_SQLSTATES = new Set(['57P01', '57P02', '57P03']);

/**
 * Any timeout in the chain rules a retry out. pg-pool reports a pool checkout
 * timeout as `timeout exceeded when trying to connect` and a connect timeout
 * as `Connection terminated due to connection timeout`, which would otherwise
 * match `Connection terminated`.
 */
const TIMEOUT_PATTERN = /timeout/i;

interface ErrorLike {
  code?: unknown;
  message?: unknown;
}

const MAX_CAUSE_DEPTH = 10;

/** The error and its `cause` chain: drizzle wraps driver errors in `DrizzleQueryError`. */
const causeChain = (error: unknown): ErrorLike[] => {
  const chain: ErrorLike[] = [];
  const seen = new Set<unknown>();
  let current = error;
  while (
    typeof current === 'object' &&
    current !== null &&
    !seen.has(current) &&
    chain.length < MAX_CAUSE_DEPTH
  ) {
    seen.add(current);
    chain.push(current as ErrorLike);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
};

const messageOf = (error: ErrorLike) => (typeof error.message === 'string' ? error.message : '');

const isConnectionErrorCode = (code: unknown) =>
  typeof code === 'string' &&
  (CONNECTION_ERROR_CODES.has(code) ||
    SERVER_GONE_SQLSTATES.has(code) ||
    /^08[\dA-Z]{3}$/.test(code));

/**
 * Whether `error`, or any error in its `cause` chain, means the connection to
 * the server failed or was closed. An error whose chain carries a timeout
 * anywhere (pool checkout or connect timeout) is not.
 */
export const isConnectionError = (error: unknown): boolean => {
  const chain = causeChain(error);
  if (chain.some((e) => TIMEOUT_PATTERN.test(messageOf(e)))) return false;
  return chain.some(
    (e) =>
      isConnectionErrorCode(e.code) ||
      CONNECTION_ERROR_MESSAGES.some((m) => messageOf(e).includes(m)),
  );
};

const describeError = (error: unknown) => {
  const root = causeChain(error).at(-1);
  if (!root) return String(error);
  return typeof root.code === 'string' ? `${root.code}: ${messageOf(root)}` : messageOf(root);
};

type TransactionFn = (transaction: (tx: any) => Promise<any>, ...rest: any[]) => Promise<any>;

/**
 * Make `db.transaction` retry, up to {@link MAX_TRANSACTION_ATTEMPTS} attempts
 * in all, a transaction whose callback did not start because of a connection
 * error. Mutates and returns `db`, keeping its type. `poolName` labels the log.
 */
export const withTransactionRetry = <DB extends { transaction: TransactionFn }>(
  db: DB,
  poolName: string,
): DB => {
  const run = db.transaction.bind(db) as TransactionFn;

  const transaction: TransactionFn = async (callback, ...rest) => {
    for (let attempt = 1; ; attempt++) {
      let started = false;
      try {
        return await run(
          async (tx) => {
            started = true;
            return callback(tx);
          },
          ...rest,
        );
      } catch (error) {
        if (started || attempt >= MAX_TRANSACTION_ATTEMPTS || !isConnectionError(error)) {
          throw error;
        }
        console.warn(
          `[db:${poolName}] transaction did not start (${describeError(error)}), retrying (${attempt}/${MAX_TRANSACTION_ATTEMPTS - 1})`,
        );
      }
    }
  };

  db.transaction = transaction as DB['transaction'];
  return db;
};
