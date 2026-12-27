// @vitest-environment node
import { EventEmitter } from 'node:events';

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { logSlowQueries } from './slowQueryLog';

afterEach(() => {
  vi.restoreAllMocks();
});

const captureLog = () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  return () => warn.mock.calls.map(([line]) => JSON.parse(line as string));
};

describe('logSlowQueries', () => {
  /** Runs each statement on a connection that answers at once, with every statement logged. */
  const logged = async (...statements: string[]) => {
    const entries = captureLog();
    const pool = new EventEmitter();
    logSlowQueries(pool, 0);
    const client = { query: async (_text: unknown) => ({ rows: [] }) };
    pool.emit('connect', client);
    for (const text of statements) await client.query({ text });
    return entries();
  };

  it('gives every run of a query one fingerprint, however many values its lists hold', async () => {
    const [one, three, other] = await logged(
      'select "id" from "messages" where "id" in ($1) and "role" = $2',
      'select "id" from "messages" where "id" in ($1, $2, $3) and "role" = $4',
      'select "id" from "topics" where "id" in ($1)',
    );

    expect(one.fingerprint).toBe(three.fingerprint);
    expect(one.fingerprint).not.toBe(other.fingerprint);
  });

  it('leaves out literals written into the statement', async () => {
    const [entry] = await logged(`select 1 where title = 'it''s private' and id = 'x'`);

    expect(entry.sql).toBe('select 1 where title = ? and id = ?');
  });
});

describe.skipIf(!process.env.DATABASE_TEST_URL)('logSlowQueries on PostgreSQL', () => {
  it('logs only statements over the threshold, without their values', async () => {
    const entries = captureLog();
    const pool = new Pool({ connectionString: process.env.DATABASE_TEST_URL, max: 1 });
    logSlowQueries(pool as any, 100);
    const db = drizzle(pool);

    try {
      await db.execute(sql`select 1`);
      await db.execute(sql`select pg_sleep(0.15), ${'typed by a user'}::text`);
      await db.transaction((tx) => tx.execute(sql`select pg_sleep(0.15)`));
      await expect(
        db.execute(sql`select 1 / (pg_sleep(0.15) is null)::int, ${'typed by a user'}::text`),
      ).rejects.toThrow();
    } finally {
      await pool.end();
    }

    const log = entries();
    expect(log.map(({ event, outcome }) => [event, outcome])).toEqual([
      ['db.slow_query', 'ok'],
      ['db.slow_query', 'ok'],
      ['db.slow_query', 'error'],
    ]);
    expect(log[0].durationMs).toBeGreaterThanOrEqual(100);
    expect(JSON.stringify(log)).not.toContain('typed');
  });
});
