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
        if (/^\s*(insert|update|delete|with "reserved_attempt")/i.test(text)) total.writes++;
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
      bucket.ms += performance.now() - started;
      bucket.received += socket.bytesRead - bytesRead;
      bucket.sent += socket.bytesWritten - bytesWritten;
      total = empty();
      expect(connects).toBe(1);
    }
  }
  return { db, measure, close: () => pool.end() };
}
