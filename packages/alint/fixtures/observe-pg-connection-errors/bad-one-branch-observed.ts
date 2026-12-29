import { observePoolErrors } from '@lobechat/database';
import { Pool as NeonPool } from '@neondatabase/serverless';
import { drizzle as neonDrizzle } from 'drizzle-orm/neon-serverless';
import { drizzle as nodeDrizzle } from 'drizzle-orm/node-postgres';
import { Pool as NodePool } from 'pg';

export const connectReplica = (driver: 'neon' | 'node', connectionString: string) => {
  if (driver === 'node') {
    const pool = new NodePool({ connectionString });
    observePoolErrors(pool, 'replica');
    return nodeDrizzle(pool);
  }

  // alint-expect
  const pool = new NeonPool({ connectionString });
  return neonDrizzle(pool);
};
