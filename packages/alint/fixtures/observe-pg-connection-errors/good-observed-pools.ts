import { observePoolErrors } from '@lobechat/database';
import { Pool as NeonPool } from '@neondatabase/serverless';
import { drizzle as neonDrizzle } from 'drizzle-orm/neon-serverless';
import { drizzle as nodeDrizzle } from 'drizzle-orm/node-postgres';
import { Pool as NodePool } from 'pg';

import { PreparedStatementClient } from './preparedStatements';

export const connect = (driver: 'neon' | 'node', connectionString: string) => {
  if (driver === 'node') {
    const pool = new NodePool({ Client: PreparedStatementClient, connectionString });
    observePoolErrors(pool, 'NodePool');
    return nodeDrizzle(pool);
  }

  const pool = new NeonPool({ connectionString });
  observePoolErrors(pool, 'NeonPool');
  return neonDrizzle(pool);
};
