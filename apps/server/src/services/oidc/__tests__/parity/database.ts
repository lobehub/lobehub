import { readFileSync } from 'node:fs';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';

import * as schema from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

const MIGRATIONS = new URL('../../../../../../../packages/database/migrations', import.meta.url)
  .pathname;

const GRANTS = new URL('../../../../../../../go/oidc/store/grants.sql', import.meta.url).pathname;
const ROLE = 'lobehub_oidc';

const TABLES = [
  'oidc_access_tokens',
  'oidc_authorization_codes',
  'oidc_clients',
  'oidc_consents',
  'oidc_device_codes',
  'oidc_grants',
  'oidc_interactions',
  'oidc_refresh_tokens',
  'oidc_sessions',
];
/** Written by the database or by Drizzle on every change, whatever the change is. */
const IGNORED_COLUMNS = new Set(['accessed_at', 'created_at', 'updated_at']);

/**
 * Opens a database of its own on a disposable PostgreSQL and brings it up to date. Test files run
 * side by side, so each one names its own.
 */
export const openDatabase = async (serverUrl: string, name: string) => {
  const admin = new Client({ connectionString: serverUrl });
  await admin.connect();
  const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!rowCount) await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const pool = new Pool({ connectionString: url.toString() });
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });

  // The service gets the rights it has in production, and nothing more.
  await pool.query(
    `DO $$ BEGIN CREATE ROLE ${ROLE}; EXCEPTION WHEN duplicate_object OR unique_violation THEN END $$`,
  );
  await pool.query(readFileSync(GRANTS, 'utf8'));
  const service = new URL(url);
  service.searchParams.set('role', ROLE);

  return {
    close: () => pool.end(),
    db: db as unknown as LobeChatDatabase,
    /** Every OIDC row, without the columns that only say when it was touched. */
    dump: async () => {
      const state: Record<string, Record<string, unknown>[]> = {};
      for (const table of TABLES) {
        const { rows } = await pool.query(`SELECT * FROM ${table}`);
        if (rows.length === 0) continue;
        state[table] = rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).filter(([column]) => !IGNORED_COLUMNS.has(column)),
          ),
        );
      }
      return state;
    },
    pool,
    reset: () => pool.query(`TRUNCATE users, workspaces, ${TABLES.join(', ')} CASCADE`),
    serviceUrl: service.toString(),
  };
};

export type ParityDatabase = Awaited<ReturnType<typeof openDatabase>>;
