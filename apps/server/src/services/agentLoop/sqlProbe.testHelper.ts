import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { expect } from 'vitest';

import * as schema from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

type Wire = { bytesRead: number; bytesWritten: number };
export function empty() {
  return { sql: 0, tx: 0, spine: 0, reads: 0, writes: 0, received: 0, sent: 0, ms: 0, calls: 0 };
}

// Isolate a single TCP connection. SQL counts come from Drizzle and bytes
// from the socket itself. No queries, arguments, ids or headers are logged.
export async function probe(connectionString: string) {
  const pool = new Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
  let connects = 0;
  pool.on('connect', () => {
    connects++;
  });
  const client = await pool.connect();
  const socket = (client as unknown as { connection: { stream: Wire } }).connection.stream;
  client.release();
  let total = empty();
  const times = new Map<ReturnType<typeof empty>, number[]>();
  const samples = async () => {
    const { rows } = await pool.query<{
      wal: string;
      indexBytes: string;
      ginBytes: string;
      waiters: string;
    }>(`
      select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'0/0')::text as wal,
        (pg_relation_size('async_tasks_metadata_idx')+pg_relation_size('agent_operations_metadata_idx'))::text as "ginBytes",
        (pg_indexes_size('async_tasks')+pg_indexes_size('agent_operations')+pg_indexes_size('agent_loop_outbox'))::text as "indexBytes",
        (select count(*) from pg_stat_activity where wait_event_type='Lock' and datname=current_database())::text as waiters`);
    return rows[0];
  };
  function timings(bucket: ReturnType<typeof empty>) {
    const entries = times.get(bucket) ?? [];
    const values = entries.toSorted((a, b) => a - b);
    const quantile = (q: number) => values[Math.max(0, Math.ceil(q * values.length) - 1)] ?? 0;
    return {
      first: entries[0],
      last: entries.at(-1),
      p50: quantile(0.5),
      p95: quantile(0.95),
      p99: quantile(0.99),
    };
  }
  const db = drizzle(pool, {
    schema,
    logger: {
      logQuery(text) {
        if (/^\s*(begin|commit|rollback|savepoint|release)\b/i.test(text)) {
          total.tx++;
          return;
        }
        total.sql++;
        if (/with recursive chain/i.test(text)) total.spine++;
        if (/^\s*(insert|update|delete|with "(?:reserved_attempt|completed_request)")/i.test(text))
          total.writes++;
        else total.reads++;
      },
    },
  }) as unknown as LobeChatDatabase;
  async function measure<T>(bucket: ReturnType<typeof empty>, fn: () => Promise<T>) {
    total = bucket;
    const { bytesRead, bytesWritten } = socket;
    const started = performance.now();
    try {
      return await fn();
    } finally {
      bucket.calls++;
      const elapsed = performance.now() - started;
      bucket.ms += elapsed;
      if (!times.has(bucket)) times.set(bucket, []);
      times.get(bucket)!.push(elapsed);
      bucket.received += socket.bytesRead - bytesRead;
      bucket.sent += socket.bytesWritten - bytesWritten;
      total = empty();
      expect(connects).toBe(1);
    }
  }
  return { db, measure, samples, timings, close: () => pool.end() };
}
