import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool as NodePool } from 'pg';

import * as schema from './schema';

export const createBillingDB = (connectionString: string) => {
  // alint-expect
  const pool = new NodePool({ connectionString, max: 10 });
  // An idle client emits 'error' on the pool when the backend connection drops.
  pool.on('error', (error) => {
    console.error('[BillingDB] idle client error:', error.message);
  });

  return drizzle(pool, { schema });
};
