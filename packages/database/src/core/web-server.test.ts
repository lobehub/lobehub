// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { enablePoolMetrics, getRegisteredPools, MAIN_DB_POOL_NAME } from './poolMetrics';
import { buildPoolOptions, getDBInstance } from './web-server';

const dbEnv = vi.hoisted(() => ({
  DATABASE_DRIVER: 'node',
  DATABASE_POOL_MAX: 3,
  DATABASE_URL: 'postgres://user:pass@127.0.0.1:1/db',
  KEY_VAULTS_SECRET: 'test-secret',
}));
vi.mock('@/config/db', () => ({ serverDBEnv: dbEnv }));

afterEach(() => {
  vi.unstubAllEnvs();
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('lobehub.dbPoolMetrics')];
});

describe('buildPoolOptions', () => {
  it('bounds the wait for a pool connection by default', () => {
    expect(buildPoolOptions({})).toEqual({ connectionTimeoutMillis: 30_000 });
  });

  it('lets DATABASE_POOL_ACQUIRE_TIMEOUT override the wait, including 0 for no limit', () => {
    expect(buildPoolOptions({ DATABASE_POOL_ACQUIRE_TIMEOUT: 5000 })).toEqual({
      connectionTimeoutMillis: 5000,
    });
    expect(buildPoolOptions({ DATABASE_POOL_ACQUIRE_TIMEOUT: 0 })).toEqual({
      connectionTimeoutMillis: 0,
    });
  });

  it('sets the pool size only when DATABASE_POOL_MAX is configured', () => {
    expect(buildPoolOptions({ DATABASE_POOL_MAX: 50 })).toEqual({
      connectionTimeoutMillis: 30_000,
      max: 50,
    });
    expect(buildPoolOptions({})).not.toHaveProperty('max');
  });

  it('keeps the server-side statement and idle-in-transaction timeouts', () => {
    expect(buildPoolOptions({ DATABASE_STATEMENT_TIMEOUT: 60_000 })).toEqual({
      connectionTimeoutMillis: 30_000,
      idle_in_transaction_session_timeout: 60_000,
      statement_timeout: 60_000,
    });
  });
});

describe('getDBInstance pool metrics', () => {
  const create = (driver: 'neon' | 'node') => {
    vi.stubEnv('NODE_ENV', 'production');
    dbEnv.DATABASE_DRIVER = driver;
    return getDBInstance() as unknown as { $client: { end: () => Promise<void> } };
  };

  it.each(['node', 'neon'] as const)(
    'registers the %s main pool once metrics are on',
    async (driver) => {
      enablePoolMetrics();
      const db = create(driver);

      const [entry] = getRegisteredPools();
      expect(getRegisteredPools()).toHaveLength(1);
      expect(entry.name).toBe(MAIN_DB_POOL_NAME);
      expect(entry.pool).toBe(db.$client);
      expect(entry.pool.options?.max).toBe(3);
      await db.$client.end();
    },
  );

  it('leaves the pool alone while metrics are off', async () => {
    const db = create('node');
    expect(getRegisteredPools()).toEqual([]);
    await db.$client.end();
  });
});
