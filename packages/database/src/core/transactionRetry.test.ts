// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isConnectionError,
  MAX_TRANSACTION_ATTEMPTS,
  withTransactionRetry,
} from './transactionRetry';

type Callback = (tx: unknown) => Promise<unknown>;

const connectionError = () =>
  Object.assign(new Error('Connection terminated unexpectedly'), { code: undefined });

/** drizzle >= 0.44 wraps the driver error of a failed statement this way. */
const drizzleQueryError = (cause: unknown) =>
  Object.assign(new Error('Failed query: begin\nparams: '), { cause, name: 'DrizzleQueryError' });

/**
 * A stand-in for a drizzle instance: each call of `transaction` takes the next
 * step, which either fails before the callback (`{ before }`), runs the
 * callback and then fails (`{ after }`), or runs the callback and returns its
 * result (`'ok'`).
 */
const fakeDB = (steps: Array<'ok' | { after: unknown } | { before: unknown }>) => {
  const tx = { kind: 'tx' };
  const transaction = vi.fn(async (callback: Callback, _config?: unknown) => {
    const step = steps.shift() ?? 'ok';
    if (typeof step === 'object' && 'before' in step) throw step.before;
    const result = await callback(tx);
    if (typeof step === 'object' && 'after' in step) throw step.after;
    return result;
  });
  return { db: { transaction }, transaction, tx };
};

describe('withTransactionRetry', () => {
  let consoleWarn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleWarn.mockRestore();
  });

  it('retries a connection error raised before the callback started, running the callback once', async () => {
    const { db, transaction, tx } = fakeDB([{ before: connectionError() }, 'ok']);
    const callback = vi.fn(async () => 'result');

    await expect(withTransactionRetry(db, 'test').transaction(callback)).resolves.toBe('result');

    expect(transaction).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(tx);
    expect(consoleWarn).toHaveBeenCalledWith(
      expect.stringContaining('[db:test] transaction did not start'),
    );
  });

  it('passes the transaction config through on every attempt', async () => {
    const { db, transaction } = fakeDB([{ before: connectionError() }, 'ok']);
    const config = { isolationLevel: 'serializable' };

    await withTransactionRetry(db, 'test').transaction(async () => 'result', config);

    expect(transaction.mock.calls.map((call) => call[1])).toEqual([config, config]);
  });

  it('does not retry a connection error raised after the callback started', async () => {
    const error = connectionError();
    const { db, transaction } = fakeDB([{ after: error }, 'ok']);
    const callback = vi.fn(async () => 'result');

    await expect(withTransactionRetry(db, 'test').transaction(callback)).rejects.toBe(error);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('does not retry when the callback itself throws a connection error', async () => {
    const error = connectionError();
    const { db, transaction } = fakeDB(['ok', 'ok']);

    await expect(
      withTransactionRetry(db, 'test').transaction(async () => {
        throw error;
      }),
    ).rejects.toBe(error);

    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an SQL error', Object.assign(new Error('relation "x" does not exist'), { code: '42P01' })],
    ['a pool checkout timeout', new Error('timeout exceeded when trying to connect')],
    [
      'a new-connection timeout',
      new Error('Connection terminated due to connection timeout', {
        cause: new Error('Connection terminated unexpectedly'),
      }),
    ],
  ])('does not retry %s raised before the callback started', async (_name, error) => {
    const { db, transaction } = fakeDB([{ before: error }, 'ok']);
    const callback = vi.fn(async () => 'result');

    await expect(withTransactionRetry(db, 'test').transaction(callback)).rejects.toBe(error);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(callback).not.toHaveBeenCalled();
  });

  it('does not retry a connect timeout wrapped in the cause of a drizzle query error', async () => {
    // pg-pool's connect timeout reads `Connection terminated due to connection timeout`,
    // which also contains the `Connection terminated` of a dropped connection.
    const error = drizzleQueryError(
      new Error('Connection terminated due to connection timeout', {
        cause: new Error('Connection terminated unexpectedly'),
      }),
    );
    const { db, transaction } = fakeDB([{ before: error }, 'ok']);
    const callback = vi.fn(async () => 'result');

    await expect(withTransactionRetry(db, 'test').transaction(callback)).rejects.toBe(error);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(callback).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it('gives up after three attempts that fail before the callback, throwing the last error', async () => {
    const errors = [connectionError(), connectionError(), connectionError()];
    const { db, transaction } = fakeDB(errors.map((before) => ({ before })));
    const callback = vi.fn(async () => 'result');

    await expect(withTransactionRetry(db, 'test').transaction(callback)).rejects.toBe(errors[2]);

    expect(MAX_TRANSACTION_ATTEMPTS).toBe(3);
    expect(transaction).toHaveBeenCalledTimes(3);
    expect(callback).not.toHaveBeenCalled();
    expect(consoleWarn).toHaveBeenCalledTimes(2);
  });

  it('recognizes a connection error wrapped in the cause of a drizzle query error', async () => {
    const shuttingDown = Object.assign(new Error('server shutting down'), { code: '08P01' });
    const { db, transaction } = fakeDB([{ before: drizzleQueryError(shuttingDown) }, 'ok']);

    await expect(withTransactionRetry(db, 'test').transaction(async () => 'result')).resolves.toBe(
      'result',
    );

    expect(transaction).toHaveBeenCalledTimes(2);
    expect(consoleWarn).toHaveBeenCalledWith(
      expect.stringContaining('08P01: server shutting down'),
    );
  });
});

describe('isConnectionError', () => {
  it.each([
    ['PgBouncer shutting down', new Error('server shutting down')],
    ['a dropped socket', new Error('Connection terminated unexpectedly')],
    ['a client after a connection error', new Error('Client has encountered a connection error')],
    ['ECONNRESET', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })],
    ['ECONNREFUSED', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
    ['EPIPE', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })],
    ['SQLSTATE class 08', Object.assign(new Error('protocol violation'), { code: '08P01' })],
    ['admin_shutdown', Object.assign(new Error('terminating connection'), { code: '57P01' })],
    ['crash_shutdown', Object.assign(new Error('crash'), { code: '57P02' })],
    ['cannot_connect_now', Object.assign(new Error('starting up'), { code: '57P03' })],
    ['a wrapped cause', drizzleQueryError(new Error('Connection terminated unexpectedly'))],
    [
      'a doubly wrapped cause',
      drizzleQueryError(new Error('outer', { cause: { code: 'ECONNRESET' } })),
    ],
  ])('accepts %s', (_name, error) => {
    expect(isConnectionError(error)).toBe(true);
  });

  it.each([
    ['an SQL error', Object.assign(new Error('syntax error'), { code: '42601' })],
    ['a unique violation', Object.assign(new Error('duplicate key'), { code: '23505' })],
    ['a pool checkout timeout', new Error('timeout exceeded when trying to connect')],
    [
      'a wrapped new-connection timeout',
      drizzleQueryError(
        new Error('Connection terminated due to connection timeout', {
          cause: new Error('Connection terminated unexpectedly'),
        }),
      ),
    ],
    [
      'a connection error with a timeout anywhere in its cause chain, in any case',
      Object.assign(
        new Error('Connection terminated unexpectedly', {
          cause: new Error('Query read TIMEOUT'),
        }),
        { code: 'ECONNRESET' },
      ),
    ],
    ['a string', 'Connection terminated'],
    ['undefined', undefined],
  ])('rejects %s', (_name, error) => {
    expect(isConnectionError(error)).toBe(false);
  });

  it('stops on a cyclic cause chain', () => {
    const error: Error & { cause?: unknown } = new Error('outer');
    error.cause = error;

    expect(isConnectionError(error)).toBe(false);
  });
});
