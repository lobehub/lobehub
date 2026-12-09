// @vitest-environment node
import { EventEmitter } from 'node:events';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { inspect } from 'node:util';

import { Client as NeonClient, Pool as NeonPool } from '@neondatabase/serverless';
import { sql } from 'drizzle-orm';
import { drizzle as nodeDrizzle } from 'drizzle-orm/node-postgres';
import { Pool as NodePool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { observePoolErrors, summarizePoolError } from './poolErrors';
import { withTransactionRetry } from './transactionRetry';

const authOk = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]);
const readyForQuery = (status: 'I' | 'T') => Buffer.from([0x5a, 0, 0, 0, 5, status.charCodeAt(0)]);

const commandComplete = (tag: string) => {
  const body = Buffer.from(`${tag}\0`);
  const header = Buffer.alloc(5);
  header.write('C', 0);
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
};

/** The FATAL ErrorResponse PgBouncer sends to a client that starts a statement while it shuts down. */
const serverShuttingDown = () => {
  const fields = Buffer.from('SFATAL\0VFATAL\0C08P01\0Mserver shutting down\0\0');
  const header = Buffer.alloc(5);
  header.write('E', 0);
  header.writeInt32BE(fields.length + 4, 1);
  return Buffer.concat([header, fields]);
};

type Drop = 'close' | 'shutting-down';

/**
 * A minimal Postgres wire-protocol server. It accepts the startup message with
 * AuthenticationOk + ReadyForQuery, then answers each simple-protocol
 * statement as successful. `dropConnection(index)` says how the connection
 * with that 0-based index ends on its first statement: `'close'` drops the
 * socket, `'shutting-down'` first sends the FATAL error PgBouncer sends while
 * it shuts down; `undefined` keeps the connection.
 */
const startFakePostgres = async (
  dropConnection: (index: number) => Drop | undefined = () => 'close',
) => {
  const sockets = new Set<Socket>();
  let connections = 0;
  let statements = 0;
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const drop = dropConnection(connections++);
    let handshakeDone = false;
    socket.on('data', (data) => {
      if (!handshakeDone) {
        handshakeDone = true;
        socket.write(Buffer.concat([authOk, readyForQuery('I')]));
        return;
      }
      statements += 1;
      if (drop === 'shutting-down') {
        socket.end(serverShuttingDown());
        return;
      }
      if (drop === 'close') {
        socket.destroy();
        return;
      }
      // Simple Query message: 'Q', int32 length, query text.
      const text = data.subarray(5).toString().replace(/\0$/, '').trim().toLowerCase();
      const tag = text.startsWith('begin')
        ? 'BEGIN'
        : text.startsWith('commit')
          ? 'COMMIT'
          : 'SELECT 0';
      socket.write(
        Buffer.concat([commandComplete(tag), readyForQuery(tag === 'COMMIT' ? 'I' : 'T')]),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    connectionString: `postgresql://user:password@127.0.0.1:${port}/db`,
    get connections() {
      return connections;
    },
    dropAllConnections: () => {
      for (const socket of sockets) socket.destroy();
    },
    get statements() {
      return statements;
    },
  };
};

type FakePostgres = Awaited<ReturnType<typeof startFakePostgres>>;

const errorLogFor = (spy: ReturnType<typeof vi.spyOn>, poolName: string) =>
  spy.mock.calls.filter((args: unknown[]) => String(args[0]).includes(poolName));

const causeMessage = (error: unknown) => (error as { cause?: Error }).cause?.message;

describe('observePoolErrors', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  let consoleWarn: ReturnType<typeof vi.spyOn>;
  let fakePostgres: FakePostgres | undefined;

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    consoleError.mockRestore();
    consoleWarn.mockRestore();
    await fakePostgres?.close();
    fakePostgres = undefined;
  });

  describe('node-postgres pool', () => {
    it('logs and discards an idle connection that the server closes', async () => {
      fakePostgres = await startFakePostgres();
      const pool = new NodePool({ connectionString: fakePostgres.connectionString });
      observePoolErrors(pool, 'idle-pool');
      const client = await pool.connect();
      client.release();
      expect(pool.idleCount).toBe(1);

      fakePostgres.dropAllConnections();

      await vi.waitFor(() => expect(errorLogFor(consoleError, 'idle-pool')).toHaveLength(1));
      expect(pool.totalCount).toBe(0);
      await pool.end();
    });

    it('releases a checked-out connection with its error as soon as the server closes it', async () => {
      fakePostgres = await startFakePostgres();
      const pool = new NodePool({ connectionString: fakePostgres.connectionString });
      observePoolErrors(pool, 'checked-out-pool');
      const client = await pool.connect();

      fakePostgres.dropAllConnections();

      await vi.waitFor(() => expect(errorLogFor(consoleError, 'checked-out-pool')).toHaveLength(1));
      expect(pool.totalCount).toBe(0);
      // The borrower's own release is now a no-op, not a double-release error.
      expect(() => client.release()).not.toThrow();
      await expect(pool.end()).resolves.toBeUndefined();
    });

    it('frees the slot of a drizzle transaction whose BEGIN the server drops', async () => {
      // drizzle runs BEGIN before its try/finally, so it never releases the
      // connection when BEGIN fails; without observePoolErrors the only slot
      // stays taken, the next transaction times out and pool.end() never resolves.
      fakePostgres = await startFakePostgres();
      const pool = new NodePool({
        connectionString: fakePostgres.connectionString,
        connectionTimeoutMillis: 500,
        max: 1,
      });
      observePoolErrors(pool, 'begin-pool');
      const db = nodeDrizzle(pool);

      const first = await db.transaction(async () => {}).catch((error: unknown) => error);
      expect(causeMessage(first)).toBe('Connection terminated unexpectedly');
      await vi.waitFor(() => expect(pool.totalCount).toBe(0));

      // The slot is free again: the next transaction gets a new connection
      // instead of timing out while waiting for one.
      const second = await db.transaction(async () => {}).catch((error: unknown) => error);
      expect(causeMessage(second)).toBe('Connection terminated unexpectedly');
      await expect(pool.end()).resolves.toBeUndefined();
    });

    it('does not surface a double release when the connection drops after BEGIN', async () => {
      fakePostgres = await startFakePostgres((index) => (index === 0 ? undefined : 'close'));
      const pool = new NodePool({ connectionString: fakePostgres.connectionString, max: 1 });
      observePoolErrors(pool, 'after-begin-pool');
      const db = nodeDrizzle(pool);

      const error = await db
        .transaction(async () => {
          fakePostgres!.dropAllConnections();
          await vi.waitFor(() =>
            expect(errorLogFor(consoleError, 'after-begin-pool')).toHaveLength(1),
          );
        })
        .catch((error_: unknown) => error_);

      expect(String(error)).not.toMatch(/Release called on client/);
      expect(String(causeMessage(error) ?? error)).toMatch(/Connection terminated|not queryable/);
      expect(pool.totalCount).toBe(0);
      await expect(pool.end()).resolves.toBeUndefined();
    });

    it('lets a retried transaction succeed on a new connection after BEGIN is refused', async () => {
      // The first connection is refused at BEGIN the way PgBouncer refuses it while
      // it shuts down; the pool has one slot, so the retry only gets a connection
      // once the refused one has been removed from the pool.
      fakePostgres = await startFakePostgres((index) =>
        index === 0 ? 'shutting-down' : undefined,
      );
      const pool = new NodePool({
        connectionString: fakePostgres.connectionString,
        connectionTimeoutMillis: 1000,
        max: 1,
      });
      observePoolErrors(pool, 'retry-pool');
      const db = withTransactionRetry(nodeDrizzle(pool), 'retry-pool');
      const callback = vi.fn(async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => {
        await tx.execute(sql`select 1`);
        return 'committed';
      });

      await expect(db.transaction(callback)).resolves.toBe('committed');

      expect(callback).toHaveBeenCalledTimes(1);
      expect(fakePostgres.connections).toBe(2);
      expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining('server shutting down'));
      expect(pool.totalCount).toBe(1);
      expect(pool.idleCount).toBe(1);
      await expect(pool.end()).resolves.toBeUndefined();
    });

    it('does not retry a transaction whose connection drops after the callback started', async () => {
      fakePostgres = await startFakePostgres((index) => (index === 0 ? undefined : 'close'));
      const pool = new NodePool({ connectionString: fakePostgres.connectionString, max: 1 });
      observePoolErrors(pool, 'started-pool');
      const db = withTransactionRetry(nodeDrizzle(pool), 'started-pool');
      const callback = vi.fn(async () => {
        fakePostgres!.dropAllConnections();
        await vi.waitFor(() => expect(errorLogFor(consoleError, 'started-pool')).toHaveLength(1));
      });

      await expect(db.transaction(callback)).rejects.toBeDefined();

      expect(callback).toHaveBeenCalledTimes(1);
      expect(fakePostgres.connections).toBe(1);
      expect(consoleWarn).not.toHaveBeenCalled();
      await expect(pool.end()).resolves.toBeUndefined();
    });
  });

  describe('neon serverless pool', () => {
    const connectionString = 'postgresql://user:password@127.0.0.1:1/db';

    it('logs an idle connection error emitted by the pool', async () => {
      const pool = new NeonPool({ connectionString });
      observePoolErrors(pool, 'neon-idle-pool');

      expect(() => pool.emit('error', new Error('idle dropped'), new EventEmitter())).not.toThrow();

      expect(errorLogFor(consoleError, 'neon-idle-pool')).toHaveLength(1);
      await pool.end();
    });

    it('releases a checked-out connection with its error exactly once', async () => {
      const pool = new NeonPool({ connectionString });
      observePoolErrors(pool, 'neon-release-pool');
      const release = vi.fn();
      const client = Object.assign(new EventEmitter(), { release });
      pool.emit('connect', client);
      pool.emit('acquire', client);
      const error = new Error('checked-out dropped');

      expect(() => client.emit('error', error)).not.toThrow();
      client.release();

      expect(release.mock.calls).toEqual([[error]]);
      expect(errorLogFor(consoleError, 'neon-release-pool')).toHaveLength(1);
      await pool.end();
    });

    it('does not release an idle connection again when it errors', async () => {
      const pool = new NeonPool({ connectionString });
      observePoolErrors(pool, 'neon-idle-release-pool');
      const release = vi.fn();
      const client = Object.assign(new EventEmitter(), { release });
      pool.emit('connect', client);
      pool.emit('acquire', client);
      pool.emit('release', undefined, client);

      client.emit('error', new Error('idle dropped'));

      expect(release).not.toHaveBeenCalled();
      await pool.end();
    });
  });

  describe('logged errors', () => {
    const PASSWORD = 'fake-pool-password-4f1c';

    /** Everything the pool logged, serialized as deeply as a log shipper might. */
    const loggedText = () =>
      inspect([...consoleError.mock.calls, ...consoleWarn.mock.calls], {
        depth: Infinity,
        getters: true,
        showHidden: true,
      });

    it('never logs the connection password of a node-postgres pool', async () => {
      fakePostgres = await startFakePostgres();
      const connectionString = fakePostgres.connectionString.replace(
        'user:password@',
        `user:${PASSWORD}@`,
      );
      const pool = new NodePool({ connectionString });
      observePoolErrors(pool, 'secret-node-pool');
      const idle = await pool.connect();
      const checkedOut = await pool.connect();
      idle.release();

      fakePostgres.dropAllConnections();
      await vi.waitFor(() => expect(errorLogFor(consoleError, 'secret-node-pool')).toHaveLength(2));
      // pg-pool attaches the failed client to an idle connection's error; log it
      // through the pool listener whatever order the listeners run in.
      pool.emit(
        'error',
        Object.assign(new Error('idle dropped'), { client: checkedOut }),
        checkedOut,
      );

      expect(errorLogFor(consoleError, 'secret-node-pool')).toHaveLength(3);
      expect(loggedText()).toContain('Connection terminated unexpectedly');
      expect(loggedText()).not.toContain(PASSWORD);
      expect(pool.totalCount).toBe(0);
      await expect(pool.end()).resolves.toBeUndefined();
    });

    it('never logs the connection password of a neon pool', async () => {
      const connectionString = `postgresql://user:${PASSWORD}@127.0.0.1:1/db`;
      const pool = new NeonPool({ connectionString });
      observePoolErrors(pool, 'secret-neon-pool');
      const client = new NeonClient({ connectionString });
      pool.emit('connect', client);
      pool.emit('acquire', client);

      client.emit('error', Object.assign(new Error('checked-out dropped'), { client }));
      pool.emit('error', Object.assign(new Error('idle dropped'), { client }), client);

      expect(errorLogFor(consoleError, 'secret-neon-pool')).toHaveLength(2);
      expect(loggedText()).toContain('idle dropped');
      expect(loggedText()).not.toContain(PASSWORD);
      await pool.end();
    });

    it('summarizes an error as its message, code, stack and cause chain', () => {
      const root = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
      const error = Object.assign(
        new Error('Connection terminated unexpectedly', { cause: root }),
        {
          client: { config: { connectionString: `postgresql://user:${PASSWORD}@db/app` } },
        },
      );

      const summary = summarizePoolError(error);

      expect(summary).toEqual({
        cause: [{ code: 'ECONNRESET', message: 'read ECONNRESET' }],
        message: 'Connection terminated unexpectedly',
        stack: expect.stringContaining('Connection terminated unexpectedly'),
      });
      expect(inspect(summary, { depth: Infinity })).not.toContain(PASSWORD);
    });
  });
});
