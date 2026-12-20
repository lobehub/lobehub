// @vitest-environment node
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type Server, type Socket } from 'node:net';

import { Pool as NeonPool } from '@neondatabase/serverless';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type AcquireOutcome,
  enablePoolMetrics,
  getRegisteredPools,
  type MeasurablePool,
  POOL_ACQUIRE_TIMEOUT_MESSAGE,
  type QueryOutcome,
  registerPoolForMetrics,
} from './poolMetrics';

const REGISTRY_KEY = Symbol.for('lobehub.dbPoolMetrics');
const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  delete (globalThis as Record<symbol, unknown>)[REGISTRY_KEY];
});

/**
 * A server that completes the Postgres startup handshake (AuthenticationOk, ReadyForQuery) and
 * then ignores every query, so a checked-out client holds its pool slot until released.
 */
async function fakePostgres() {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', () => {
      const ready = Buffer.alloc(15);
      ready.write('R', 0);
      ready.writeInt32BE(8, 1);
      ready.writeInt32BE(0, 5);
      ready.write('Z', 9);
      ready.writeInt32BE(5, 10);
      ready.write('I', 14);
      socket.write(ready);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  return `postgres://user:pass@127.0.0.1:${(server.address() as { port: number }).port}/db`;
}

/** Records what the pools report to the metrics endpoint. */
const recordObservations = () => {
  const acquires: { outcome: AcquireOutcome; pool: string; seconds: number }[] = [];
  const queries: { outcome: QueryOutcome; pool: string; seconds: number }[] = [];
  enablePoolMetrics({
    acquire: (pool, outcome, seconds) => acquires.push({ outcome, pool, seconds }),
    query: (pool, outcome, seconds) => queries.push({ outcome, pool, seconds }),
  });
  return { acquires, queries };
};

describe('pool metrics registry', () => {
  it('leaves pools untouched until metrics are enabled', () => {
    const pool = new Pool({ connectionString: 'postgres://127.0.0.1:1/db' });
    const connect = pool.connect;

    registerPoolForMetrics('app', pool as unknown as MeasurablePool);

    expect(pool.connect).toBe(connect);
    expect(getRegisteredPools()).toEqual([]);
  });

  it('reads the real counters of a pg pool and counts checkouts that time out waiting', async () => {
    enablePoolMetrics();
    const pool = new Pool({
      connectionString: await fakePostgres(),
      connectionTimeoutMillis: 200,
      max: 1,
    });
    pool.on('error', () => {});
    cleanups.push(() => pool.end().catch(() => {}));
    registerPoolForMetrics('app', pool as unknown as MeasurablePool);
    registerPoolForMetrics('app', pool as unknown as MeasurablePool);

    const [entry] = getRegisteredPools();
    expect(getRegisteredPools()).toHaveLength(1);
    expect(entry.name).toBe('app');
    expect(entry.pool.options?.max).toBe(1);
    const counts = () => [entry.pool.totalCount, entry.pool.idleCount, entry.pool.waitingCount];

    // The only connection is checked out; the next checkout waits for it.
    const client = await pool.connect();
    const waiting = new Promise<Error>((resolve) => {
      pool.connect((error) => resolve(error as Error));
    });
    expect(counts()).toEqual([1, 0, 1]);

    // It gives up after connectionTimeoutMillis: an acquire timeout (callback form).
    expect((await waiting).message).toBe(POOL_ACQUIRE_TIMEOUT_MESSAGE);
    expect(entry.acquireTimeouts).toBe(1);
    expect(counts()).toEqual([1, 0, 0]);

    // pg-pool's query() checks out through the wrapped connect() too.
    await expect(pool.query('select 1')).rejects.toThrow(POOL_ACQUIRE_TIMEOUT_MESSAGE);
    expect(entry.acquireTimeouts).toBe(2);

    client.release();
    expect(counts()).toEqual([1, 1, 0]);
  });

  it('does not count a connection that fails to open as an acquire timeout', async () => {
    enablePoolMetrics();
    // Nothing listens on port 1: opening the connection fails, no checkout waits in the queue.
    const pool = new Pool({ connectionString: 'postgres://127.0.0.1:1/db', max: 1 });
    pool.on('error', () => {});
    cleanups.push(() => pool.end().catch(() => {}));
    registerPoolForMetrics('app', pool as unknown as MeasurablePool);

    await expect(pool.connect()).rejects.toThrow();
    expect(getRegisteredPools()[0].acquireTimeouts).toBe(0);
  });

  it('wraps a Neon pool the same way', async () => {
    enablePoolMetrics();
    const pool = new NeonPool({ connectionString: 'postgres://user:pass@127.0.0.1:1/db', max: 3 });
    registerPoolForMetrics('app', pool as unknown as MeasurablePool);

    const [entry] = getRegisteredPools();
    expect(entry.pool.options?.max).toBe(3);
    expect([entry.pool.totalCount, entry.pool.idleCount, entry.pool.waitingCount]).toEqual([
      0, 0, 0,
    ]);
    await pool.end();
  });

  it('times every checkout by outcome: ok, timeout after waiting, error opening a connection', async () => {
    const { acquires } = recordObservations();
    const pool = new Pool({
      connectionString: await fakePostgres(),
      connectionTimeoutMillis: 200,
      max: 1,
    });
    pool.on('error', () => {});
    cleanups.push(() => pool.end().catch(() => {}));
    registerPoolForMetrics('app', pool as unknown as MeasurablePool);

    const client = await pool.connect();
    await new Promise<void>((resolve) => pool.connect(() => resolve()));
    client.release();
    expect(acquires.map(({ outcome, pool }) => [pool, outcome])).toEqual([
      ['app', 'acquired'],
      ['app', 'timeout'],
    ]);
    // The timed-out checkout waited the whole connectionTimeoutMillis in the queue.
    expect(acquires[1].seconds).toBeGreaterThanOrEqual(0.19);
    expect(getRegisteredPools()[0].acquireTimeouts).toBe(1);

    const refused = new Pool({ connectionString: 'postgres://127.0.0.1:1/db', max: 1 });
    refused.on('error', () => {});
    cleanups.push(() => refused.end().catch(() => {}));
    registerPoolForMetrics('app', refused as unknown as MeasurablePool);
    await expect(refused.connect()).rejects.toThrow();
    expect(acquires.at(-1)).toMatchObject({ outcome: 'error', pool: 'app' });
    expect(getRegisteredPools()[1].acquireTimeouts).toBe(0);
  });

  it('does not time anything when no endpoint has set observers', async () => {
    enablePoolMetrics();
    const pool = new Pool({ connectionString: await fakePostgres(), max: 1 });
    cleanups.push(() => pool.end().catch(() => {}));
    registerPoolForMetrics('app', pool as unknown as MeasurablePool);

    const client = await pool.connect();
    client.release();
    expect(getRegisteredPools()[0].acquireTimeouts).toBe(0);
  });
});

// Real PostgreSQL: statements go through drizzle the way the app runs them.
describe.skipIf(!process.env.DATABASE_TEST_URL)('pool metrics on PostgreSQL', () => {
  it('credits a queued pool.query wait and its SQL to the borrower, not the releaser', async () => {
    const als = new AsyncLocalStorage<string>();
    const seen: string[] = [];
    enablePoolMetrics({
      acquire: () => seen.push('pool.' + als.getStore()),
      query: () => seen.push('query.' + als.getStore()),
    });
    const pool = new Pool({ connectionString: process.env.DATABASE_TEST_URL, max: 1 });
    cleanups.push(() => pool.end());
    registerPoolForMetrics('app', pool as unknown as MeasurablePool);
    const first = await als.run('first', () => pool.connect());
    const second = als.run('second', () => pool.query('select 1 as one'));
    const queued = pool.waitingCount;
    als.run('first', () => first.release());
    expect((await second).rows).toEqual([{ one: 1 }]);
    expect(queued).toBe(1);
    expect(seen).toEqual(['pool.first', 'pool.second', 'query.second']);
    expect(pool.idleCount).toBe(1);
  });

  it('times each statement once, plain or in a transaction, and each checkout', async () => {
    const { acquires, queries } = recordObservations();
    const pool = new Pool({ connectionString: process.env.DATABASE_TEST_URL, max: 2 });
    cleanups.push(() => pool.end());
    registerPoolForMetrics('app', pool as unknown as MeasurablePool);
    const db = drizzle(pool);

    // A plain statement: pool.query() checks out once and runs one query on the connection.
    await db.execute(sql`select pg_sleep(0.05)`);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatchObject({ outcome: 'ok', pool: 'app' });
    expect(queries[0].seconds).toBeGreaterThanOrEqual(0.04);
    expect(acquires.map(({ outcome }) => outcome)).toEqual(['acquired']);

    // A transaction checks out once and runs BEGIN, its statements and COMMIT on that connection.
    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      await tx.execute(sql`select 2`);
    });
    expect(queries).toHaveLength(1 + 4);
    expect(acquires).toHaveLength(2);

    // A failing statement is timed too, and the caller still gets its error.
    await expect(db.execute(sql`select * from no_such_table`)).rejects.toThrow();
    expect(queries).toHaveLength(6);
    expect(queries.map(({ outcome }) => outcome)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'error']);

    // pg's callback form, as pg-pool's own pool.query() calls it.
    const client = await pool.connect();
    await new Promise<void>((resolve) => {
      client.query('select broken syntax here', () => resolve());
    });
    client.release();
    expect(queries.at(-1)).toMatchObject({ outcome: 'error', pool: 'app' });
  });

  it('keeps checkouts and statements working when an observer throws', async () => {
    enablePoolMetrics({
      acquire: () => {
        throw new Error('private request ticket');
      },
      query: () => {
        throw new Error('private SQL parameters');
      },
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pool = new Pool({ connectionString: process.env.DATABASE_TEST_URL, max: 1 });
    cleanups.push(() => pool.end());
    registerPoolForMetrics('app', pool as unknown as MeasurablePool);

    // Callback form (pool.query) and promise form (drizzle) both still complete and release.
    expect((await pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
    const db = drizzle(pool);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
    });
    expect(pool.idleCount).toBe(1);
    expect(errors).toHaveBeenCalledWith('[dbQueryTiming] observer failed');
    expect(JSON.stringify(errors.mock.calls)).not.toContain('private');
    errors.mockImplementation(() => {
      throw new Error('log sink unavailable');
    });
    expect((await pool.query('select 2 as two')).rows).toEqual([{ two: 2 }]);
    expect(pool.idleCount).toBe(1);
  });
});

describe('pool metrics async context', () => {
  it('observes a callback checkout and statement in the async context that issued them', async () => {
    const als = new AsyncLocalStorage<string>();
    const seen: (string | undefined)[] = [];
    enablePoolMetrics({
      acquire: () => seen.push(als.getStore()),
      query: () => seen.push(als.getStore()),
    });

    // A pool that hands its connection over, and a connection that answers, from other contexts:
    // the way pg-pool serves a waiting checkout from the releaser and pg answers from its socket.
    let onConnect: ((client: { query: (...args: unknown[]) => unknown }) => void) | undefined;
    const pending: (() => void)[] = [];
    const client = {
      query: (...args: unknown[]) => {
        const callback = args[1] as (error: unknown, result: unknown) => void;
        pending.push(() => als.run('socket', () => callback(null, { rows: [] })));
      },
    };
    const pool = {
      connect: (callback: (error: unknown, client: unknown) => void) => {
        pending.push(() => als.run('releaser', () => callback(null, client)));
      },
      idleCount: 0,
      on: (_event: 'connect', listener: typeof onConnect) => {
        onConnect = listener;
      },
      totalCount: 1,
      waitingCount: 0,
    };
    registerPoolForMetrics('app', pool as unknown as MeasurablePool);
    onConnect!(client);

    const finished = new Promise<string | undefined>((resolve) => {
      als.run('agent-step', () => {
        (pool.connect as (callback: (error: unknown, client: any) => void) => void)(
          (_error, checkedOut) => {
            checkedOut.query('select 1', () => resolve(als.getStore()));
          },
        );
      });
    });
    pending.shift()!();
    pending.shift()!();

    // The caller's own callbacks keep the driver's context; only the checkout callback is bound.
    await expect(finished).resolves.toBe('socket');
    expect(seen).toEqual(['agent-step', 'agent-step']);
  });
});
