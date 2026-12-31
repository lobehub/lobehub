const MAX_CAUSE_DEPTH = 5;
const MAX_STATEMENT_CHARS = 1000;
const MAX_TEXT_CHARS = 500;

const FAILED_QUERY_PREFIX = 'Failed query:';
/** Postgres prints the values of the rejected row behind this one. */
const FAILING_ROW_PREFIX = 'Failing row contains';

/** Diagnostics of a Postgres driver error that never hold a whole column value. */
const DRIVER_FIELDS = [
  'code',
  'severity',
  'schema',
  'table',
  'column',
  'constraint',
  'dataType',
  'routine',
] as const;

export interface DrizzleQueryErrorLike {
  cause?: unknown;
  message?: string;
  name?: string;
  params?: unknown;
  query?: unknown;
}

const isObjectLike = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max)}… (${value.length} chars)` : value;

/**
 * Drizzle wraps every failed statement / transaction in a `DrizzleQueryError`
 * whose `message` is `` `Failed query: <sql>\nparams: <bound values>` ``, and
 * whose `cause` is the driver error.
 *
 * That wrapper message is what tRPC puts on the wire — and the chat input
 * renders `error.message` verbatim — so a routine constraint violation reaches
 * the user as a wall of SQL plus every bound parameter, including their own
 * message body. Meanwhile the actionable part (SQLSTATE, constraint name) only
 * exists on the driver error, which never leaves the server.
 *
 * We deliberately avoid `instanceof`: the error crosses bundler boundaries
 * (app router / worker bundles carry their own copy of the class), so class
 * identity is not stable. Match the shape Drizzle always produces instead.
 */
export const isDrizzleQueryError = (error: unknown): error is DrizzleQueryErrorLike => {
  if (!isObjectLike(error)) return false;
  if (error.name === 'DrizzleQueryError') return true;

  return (
    typeof error.message === 'string' &&
    error.message.startsWith(FAILED_QUERY_PREFIX) &&
    'query' in error &&
    'params' in error
  );
};

const carriesQuery = (error: unknown) =>
  isDrizzleQueryError(error) ||
  (isObjectLike(error) &&
    typeof error.message === 'string' &&
    error.message.startsWith(FAILED_QUERY_PREFIX));

/** The statement without its bound values, whose number is all that is kept. */
const describeStatement = (error: Record<string, unknown>) => {
  const message = typeof error.message === 'string' ? error.message : '';
  const paramsStart = message.indexOf('\nparams:');
  const statement =
    typeof error.query === 'string'
      ? `${FAILED_QUERY_PREFIX} ${error.query}`
      : paramsStart === -1
        ? message
        : message.slice(0, paramsStart);
  const count = Array.isArray(error.params) ? `${error.params.length} ` : '';

  return `${clip(statement, MAX_STATEMENT_CHARS)}\nparams: [${count}bound values omitted]`;
};

/** The `at …` lines only: V8 starts a stack with the message, values included. */
const stackFrames = (error: Record<string, unknown>) => {
  if (typeof error.stack !== 'string' || typeof error.message !== 'string') return '';

  const messageStart = error.stack.indexOf(error.message);
  return messageStart === -1 ? '' : error.stack.slice(messageStart + error.message.length);
};

const toLoggable = (error: unknown, depth: number): unknown => {
  if (!isObjectLike(error)) return error;

  const loggable = new Error(
    carriesQuery(error)
      ? describeStatement(error)
      : clip(typeof error.message === 'string' ? error.message : '', MAX_TEXT_CHARS),
  );
  loggable.name = typeof error.name === 'string' ? error.name : 'Error';
  loggable.stack = `${loggable.name}: ${loggable.message}${stackFrames(error)}`;

  for (const field of DRIVER_FIELDS) {
    const value = error[field];
    if (typeof value === 'string')
      Object.assign(loggable, { [field]: clip(value, MAX_TEXT_CHARS) });
  }
  // `Key (id)=(msg_1) already exists.` names the row to look at.
  if (typeof error.detail === 'string' && !error.detail.startsWith(FAILING_ROW_PREFIX))
    Object.assign(loggable, { detail: clip(error.detail, MAX_TEXT_CHARS) });

  if (error.cause && depth < MAX_CAUSE_DEPTH) loggable.cause = toLoggable(error.cause, depth + 1);

  return loggable;
};

/**
 * A copy of a database failure that is safe to print: statement, driver
 * diagnostics and stack stay, bound values go. They are user content, and a
 * batch insert carries megabytes of it, which every console hook then has to
 * process on the main thread.
 *
 * Anything that holds no failed query is returned as it is.
 */
export const toLoggableDatabaseError = (error: unknown): unknown => {
  let current = error;

  for (let depth = 0; current && depth <= MAX_CAUSE_DEPTH; depth++) {
    if (carriesQuery(current)) return toLoggable(error, 0);

    current = (current as { cause?: unknown }).cause;
  }

  return error;
};
