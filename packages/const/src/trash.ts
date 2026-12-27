/**
 * How long a trashed item stays restorable before the purge sweep hard-deletes
 * it. Mirrors the retention most desktop / cloud recycle bins use, long enough
 * that a Monday "where did my chat go" still finds last month's cleanup.
 */
export const TRASH_RETENTION_DAYS = 30;

export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** Page size the recycle bin UI asks for; keeps the first paint cheap. */
export const TRASH_LIST_PAGE_SIZE = 50;

/**
 * Roots one "empty trash" request purges before handing control back to the
 * client, which repeats while more remain. Each purge is serial and may call
 * storage, so this keeps a single request well inside its time budget.
 */
export const TRASH_EMPTY_BATCH_SIZE = 50;

/** Roots the purge sweep hard-deletes per invocation. Bounded so one cron tick never runs away. */
export const TRASH_PURGE_BATCH_SIZE = 200;

/**
 * Wall-clock budget of one "empty trash" request or sweep tick. Once spent and
 * at least one root is purged, no further root (nor, in the sweep, expired
 * agent document) is started and the rest is left for the next call. A batch
 * of slow roots (an agent with a long history, topics with many attachments)
 * then spreads over several requests instead of hitting the function time
 * limit, which kills the request mid-root and rolls that root back.
 */
export const TRASH_PURGE_TIME_BUDGET_MS = 60_000;
