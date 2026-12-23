import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { expect } from 'vitest';

import * as schema from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { attachPlans } from './sqlPlans.testHelper';

type Wire = { bytesRead: number; bytesWritten: number };
export function empty() {
  return {
    writesByTable: {} as Record<string, number>,
    sql: 0,
    tx: 0,
    spine: 0,
    reads: 0,
    writes: 0,
    received: 0,
    sent: 0,
    ms: 0,
    calls: 0,
  };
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
  const [info] = (await client.query("select current_setting('is_superuser') as admin")).rows;
  if (info.admin === 'on') await client.query('SET track_wal_io_timing=on');
  const plans =
    process.env.LOOP_PROFILE_PLANS === '1' ? await attachPlans(client, pool) : undefined;
  client.release();
  let total = empty();
  const times = new Map<ReturnType<typeof empty>, number[]>();
  const samples = async () => {
    // The counters describe the entire local instance. Flush this backend's
    // pending increments and flag other active backends in the measurement.
    await pool.query('select pg_stat_force_next_flush()');
    const { rows } = await pool.query<{
      walSync: string;
      walSyncMs: string | null;
      others: string;
      wal: string;
      indexBytes: string;
      ginBytes: string;
      waiters: string;
    }>(`
      select (select wal_sync from pg_stat_wal)::text as "walSync",
        (case when current_setting('track_wal_io_timing')='on' then
          (select wal_sync_time from pg_stat_wal) end)::text as "walSyncMs",
        (select count(*) from pg_stat_activity where backend_type='client backend' and
          state<>'idle' and pid<>pg_backend_pid())::text as others,
        pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'0/0')::text as wal,
        (select coalesce(sum(pg_relation_size(i.indexrelid)),0) from pg_index i
           join pg_class c on c.oid=i.indexrelid join pg_am a on c.relam=a.oid
           where a.amname='gin' and i.indrelid in ('messages'::regclass,'message_plugins'::regclass,
             'agent_operations'::regclass,'topics'::regclass))::text as "ginBytes",
        (pg_indexes_size('messages')+pg_indexes_size('message_plugins')+pg_indexes_size('agent_operations')+pg_indexes_size('topics'))::text as "indexBytes",
        (select count(*) from pg_stat_activity where wait_event_type='Lock' and datname=current_database())::text as waiters`);
    return rows[0];
  };
  function timings(bucket: ReturnType<typeof empty> | number[]) {
    const entries = Array.isArray(bucket) ? bucket : (times.get(bucket) ?? []);
    const values = entries.toSorted((a, b) => a - b);
    const quantile = (q: number) => values[Math.max(0, Math.ceil(q * values.length) - 1)] ?? 0;
    return {
      first: entries[0],
      mean: entries.length ? entries.reduce((n, value) => n + value, 0) / entries.length : 0,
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
        if (process.env.LOOP_PROFILE_SQL === '1')
          console.info('SQL', text.replaceAll(/\s+/g, ' ').slice(0, 4000));
        if (/with recursive chain/i.test(text)) total.spine++;
        const mutation =
          /\b(?:insert\s+into|update|delete\s+from)\s+"?([a-z_]+)"?(?:\s+set|\s*\(|\s+where|\s+values)/i.exec(
            text,
          );
        if (mutation) {
          total.writes++;
          const table = mutation[1];
          total.writesByTable[table] = (total.writesByTable[table] ?? 0) + 1;
        } else total.reads++;
      },
    },
  }) as unknown as LobeChatDatabase;
  async function measure<T>(bucket: ReturnType<typeof empty>, fn: () => Promise<T>) {
    total = bucket;
    if (process.env.LOOP_PROFILE_SQL === '1') console.info('PHASE', fn.toString().slice(0, 90));
    plans?.phase(bucket);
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
      plans?.phase();
      total = empty();
      expect(connects).toBe(1);
    }
  }
  return { db, measure, samples, timings, plans, close: () => pool.end() };
}
