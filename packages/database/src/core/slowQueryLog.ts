import { createHash } from 'node:crypto';

import type { MeasurableClient } from './queryTiming';
import { measureQueries } from './queryTiming';

/** Drizzle lists every selected column first, so a long statement keeps more of its end. */
const SQL_HEAD = 600;
const SQL_TAIL = 2400;

interface LoggablePool {
  on: (event: 'connect', listener: (client: MeasurableClient) => void) => unknown;
}

const textOf = (query: unknown): string | undefined => {
  const text = typeof query === 'string' ? query : (query as { text?: unknown } | null)?.text;
  return typeof text === 'string' ? text : undefined;
};

/**
 * The statement without anything a user typed, equal for every run of the same query: literals and
 * parameter numbers become `?` (a longer list shifts the numbers after it), and lists of any length
 * become one placeholder.
 */
const normalizeSQL = (text: string) =>
  text
    .replaceAll(/'(?:[^']|'')*'|\$\d+/g, '?')
    .replaceAll(/\(\s*\?(?:\s*,\s*\?)*\s*\)/g, '(…)')
    .replaceAll(/\(…\)(?:\s*,\s*\(…\))+/g, '(…)')
    .replaceAll(/\s+/g, ' ')
    .trim();

const shorten = (sql: string) =>
  sql.length > SQL_HEAD + SQL_TAIL ? `${sql.slice(0, SQL_HEAD)} … ${sql.slice(-SQL_TAIL)}` : sql;

/**
 * Logs each statement on `pool` that takes `thresholdMs` or longer as one JSON line, so a log
 * platform can filter by `event` and group by `fingerprint`. The time is what the application
 * waited once it had a connection, including the network and any lock wait.
 */
export const logSlowQueries = (pool: LoggablePool, thresholdMs: number) => {
  pool.on('connect', (client) =>
    measureQueries(client, (outcome, seconds, query) => {
      const durationMs = Math.round(seconds * 1000);
      if (durationMs < thresholdMs) return;
      const text = textOf(query);
      if (!text) return;

      const sql = normalizeSQL(text);
      console.warn(
        JSON.stringify({
          durationMs,
          event: 'db.slow_query',
          fingerprint: createHash('sha256').update(sql).digest('hex').slice(0, 12),
          outcome,
          sql: shorten(sql),
        }),
      );
    }),
  );
};
