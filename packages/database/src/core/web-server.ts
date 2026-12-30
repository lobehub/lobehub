import { neonConfig, Pool as NeonPool } from '@neondatabase/serverless';
import { drizzle as neonDrizzle } from 'drizzle-orm/neon-serverless';
import { drizzle as nodeDrizzle } from 'drizzle-orm/node-postgres';
import { Pool as NodePool } from 'pg';
import ws from 'ws';

import { serverDBEnv } from '@/config/db';

import * as schema from '../schemas';
import type { LobeChatDatabase } from '../type';
import { observePoolErrors } from './poolErrors';
import { MAIN_DB_POOL_NAME, registerPoolForMetrics } from './poolMetrics';
import { PreparedStatementClient } from './preparedStatements';
import { logSlowQueries } from './slowQueryLog';
import { withTransactionRetry } from './transactionRetry';

const DEFAULT_POOL_ACQUIRE_TIMEOUT_MS = 30_000;

/**
 * Pool options shared by the node and neon drivers.
 *
 * `connectionTimeoutMillis` bounds the wait for a free pool connection. pg's default is 0 (wait
 * forever): on 2026-11-02 one exhausted pool hung every request on its Vercel instance for 300s
 * until the function timed out, instead of failing the requests that could not get a connection.
 */
export const buildPoolOptions = (env: {
  DATABASE_POOL_ACQUIRE_TIMEOUT?: number;
  DATABASE_POOL_MAX?: number;
  DATABASE_STATEMENT_TIMEOUT?: number;
}) => {
  // When DATABASE_STATEMENT_TIMEOUT is set, Postgres aborts any statement (and any
  // transaction left idle) exceeding it on the server side, so a stuck query can't
  // block indefinitely. Omit the keys entirely when unset to keep Postgres' defaults.
  const statementTimeout = env.DATABASE_STATEMENT_TIMEOUT;

  return {
    connectionTimeoutMillis: env.DATABASE_POOL_ACQUIRE_TIMEOUT ?? DEFAULT_POOL_ACQUIRE_TIMEOUT_MS,
    // Omit `max` when unset so pg / Neon keep their default of 10 connections per pool.
    ...(env.DATABASE_POOL_MAX ? { max: env.DATABASE_POOL_MAX } : {}),
    ...(statementTimeout
      ? {
          idle_in_transaction_session_timeout: statementTimeout,
          statement_timeout: statementTimeout,
        }
      : {}),
  };
};

type DBInstanceEnv = Parameters<typeof buildPoolOptions>[0] & {
  DATABASE_DRIVER: 'neon' | 'node';
  DATABASE_PREPARED_STATEMENTS?: boolean;
  DATABASE_SLOW_QUERY_MS?: number;
  DATABASE_URL?: string;
  KEY_VAULTS_SECRET?: string;
};

export const getDBInstance = (env: DBInstanceEnv = serverDBEnv): LobeChatDatabase => {
  // In test environment, return a mock instance to avoid initialization errors
  if (process.env.NODE_ENV === 'test') return {} as LobeChatDatabase;

  if (!env.KEY_VAULTS_SECRET) {
    throw new Error(
      ` \`KEY_VAULTS_SECRET\` is not set, please set it in your environment variables.

If you don't have it, please run \`openssl rand -base64 32\` to create one.
`,
    );
  }

  const connectionString = env.DATABASE_URL;

  if (!connectionString) {
    throw new Error(`You are try to use database, but "DATABASE_URL" is not set correctly`);
  }

  const poolOptions = buildPoolOptions(env);

  if (env.DATABASE_DRIVER === 'node') {
    const client = new NodePool({
      connectionString,
      ...poolOptions,
      ...(env.DATABASE_PREPARED_STATEMENTS ? { Client: PreparedStatementClient } : {}),
    });
    // Without an 'error' listener a dropped connection becomes an uncaughtException and exits
    // the process; a checked-out connection that drops is also removed from the pool right away.
    observePoolErrors(client, 'NodePool');
    registerPoolForMetrics(MAIN_DB_POOL_NAME, client);
    if (env.DATABASE_SLOW_QUERY_MS) logSlowQueries(client, env.DATABASE_SLOW_QUERY_MS);
    return withTransactionRetry(nodeDrizzle(client, { schema }), 'NodePool');
  }

  if (process.env.MIGRATION_DB === '1') {
    // https://github.com/neondatabase/serverless/blob/main/CONFIG.md#websocketconstructor-typeof-websocket--undefined
    neonConfig.webSocketConstructor = ws;
  }

  const client = new NeonPool({ connectionString, ...poolOptions });
  // NeonPool runs over WebSocket and ships the same pg-pool port, so the same handling applies.
  observePoolErrors(client, 'NeonPool');
  registerPoolForMetrics(MAIN_DB_POOL_NAME, client);
  if (env.DATABASE_SLOW_QUERY_MS) logSlowQueries(client, env.DATABASE_SLOW_QUERY_MS);
  return withTransactionRetry(neonDrizzle(client, { schema }), 'NeonPool');
};

// Keep database accessors importable without constructing the legacy serverDB singleton.
let cachedDB: LobeChatDatabase | null = null;

export const getServerDBInstance = (): LobeChatDatabase => {
  try {
    return (cachedDB ??= getDBInstance());
  } catch (error) {
    console.error('❌ Failed to initialize database:', error);
    throw error;
  }
};

export const getServerDB = async (): Promise<LobeChatDatabase> => getServerDBInstance();
