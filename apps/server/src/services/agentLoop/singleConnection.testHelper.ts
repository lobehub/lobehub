import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, expect } from 'vitest';

import { getTestDatabaseUrl, getTestDB } from '@/database/core/getTestDB';
import * as schema from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

/** PGlite serializes queries. Exercise the same boundary on PostgreSQL, where
 * a default pool would silently grant a second connection to a stale reader. */
export async function singleConnectionTestDB() {
  const migrated = await getTestDB();
  if (process.env.TEST_SERVER_DB !== '1') return migrated;
  const pool = new Pool({
    connectionString: await getTestDatabaseUrl(),
    connectionTimeoutMillis: 1000,
    idleTimeoutMillis: 0,
    max: 1,
  });
  let connections = 0;
  pool.on('connect', () => {
    connections++;
  });
  afterAll(async () => {
    const pending = pool.waitingCount;
    await pool.end();
    expect(pending).toBe(0);
    expect(connections).toBeLessThanOrEqual(1);
  });
  return drizzle(pool, { schema }) as unknown as LobeChatDatabase;
}
