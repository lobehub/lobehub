import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';

import * as schema from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

const MIGRATIONS = fileURLToPath(
  new URL('../../../../../../../packages/database/migrations', import.meta.url),
);
const GRANTS = fileURLToPath(
  new URL('../../../../../../../go/pkg/oidc/store/grants.sql', import.meta.url),
);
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

const TEMPLATE = 'oidc_parity_template';
/** Any number, as long as nothing else on the server uses it. */
const LOCK = 7_106_042;

const exists = async (admin: Client, name: string) => {
  const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  return !!rowCount;
};

/**
 * Opens a new database on a disposable PostgreSQL. Test files run side by side, also those of
 * another run, so each one gets its own. The migrations run once and one file at a time: together they need more locks than a
 * server has by default. The others are copies.
 */
export const openDatabase = async (serverUrl: string, suite: string) => {
  const name = `${suite}_${randomBytes(4).toString('hex')}`;
  const at = (database: string) => {
    const url = new URL(serverUrl);
    url.pathname = `/${database}`;
    return url;
  };

  const admin = new Client({ connectionString: serverUrl });
  await admin.connect();
  try {
    await admin.query('SELECT pg_advisory_lock($1)', [LOCK]);
    if (!(await exists(admin, TEMPLATE))) await admin.query(`CREATE DATABASE ${TEMPLATE}`);
    const template = new Pool({ connectionString: at(TEMPLATE).toString() });
    await migrate(drizzle(template), { migrationsFolder: MIGRATIONS }).finally(() =>
      template.end(),
    );
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE}`);
  } finally {
    await admin.end(); // which releases the lock
  }

  const url = at(name);
  const pool = new Pool({ connectionString: url.toString() });
  const db = drizzle(pool, { schema });

  // The service gets the rights it has in production, and nothing more.
  await pool.query(
    `DO $$ BEGIN CREATE ROLE ${ROLE}; EXCEPTION WHEN duplicate_object OR unique_violation THEN END $$`,
  );
  await pool.query(readFileSync(GRANTS, 'utf8'));
  const service = new URL(url);
  service.searchParams.set('role', ROLE);

  return {
    close: async () => {
      await pool.end();
      const server = new Client({ connectionString: serverUrl });
      await server.connect();
      await server.query(`DROP DATABASE ${name} WITH (FORCE)`).finally(() => server.end());
    },
    db: db as unknown as LobeChatDatabase,
    /** Every OIDC row, without the columns that only say when it was touched. */
    dump: async () => {
      const state: Record<string, Record<string, unknown>[]> = {};
      for (const table of TABLES) {
        const { rows } = await pool.query(`SELECT * FROM ${table}`);
        if (rows.length === 0) continue;
        // Only the Go service has more than one domain to remember, and knows who holds a code.
        for (const { data } of rows) {
          delete data?.lobeClaim;
          delete data?.lobeHost;
          // It also notes the time of a sign-in at once. Node does it once every question is
          // answered, which is too late.
          for (const answer of [data?.result, data?.lastSubmission]) delete answer?.login?.ts;
        }
        state[table] = rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).filter(([column]) => !IGNORED_COLUMNS.has(column)),
          ),
        );
      }
      return state;
    },
    pool,
    /**
     * Leaves two users and nothing else. It goes without the foreign keys: they would lock nearly
     * every table, which is too much for a server when several test files do it at once.
     */
    reset: () =>
      pool.query(`BEGIN;
        SET LOCAL session_replication_role = replica;
        TRUNCATE ${TABLES.join(', ')};
        DELETE FROM workspaces;
        DELETE FROM users;
        INSERT INTO users (id, email, full_name, email_verified) VALUES
          ('user_a', 'a@example.com', 'Ann A', true), ('user_b', 'b@example.com', NULL, false);
        COMMIT`),
    serviceUrl: service.toString(),
  };
};

export type ParityDatabase = Awaited<ReturnType<typeof openDatabase>>;
