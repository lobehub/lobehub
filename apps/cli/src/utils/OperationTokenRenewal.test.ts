import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { createCodexJwtFile } from '@lobechat/heterogeneous-agents/spawn';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hydrateJwtFromFile, JWT_FILE_ENV } from '../auth/envJwt';
import { createOperationTokenRenewal } from './OperationTokenRenewal';

vi.mock('./logger', () => ({ log: { warn: vi.fn() } }));

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-09-14T00:00:00.000Z').getTime();

const token = (payload: Record<string, unknown>) =>
  ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'sig'].join('.');
const operationToken = (expiresAt: number) =>
  token({ exp: Math.floor(expiresAt / 1000), purpose: 'hetero-operation' });

const originalJwt = process.env.LOBEHUB_JWT;
const originalJwtFile = process.env[JWT_FILE_ENV];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  if (originalJwt === undefined) delete process.env.LOBEHUB_JWT;
  else process.env.LOBEHUB_JWT = originalJwt;
  if (originalJwtFile === undefined) delete process.env[JWT_FILE_ENV];
  else process.env[JWT_FILE_ENV] = originalJwtFile;
});

/**
 * Regression: a Goal Task ran past the four hours its operation token was
 * signed for. From then on every ingest — heartbeats included — was rejected
 * with "exp claim timestamp check failed", so the run's output and its
 * completion never reached the server while the agent kept working.
 */
describe('createOperationTokenRenewal', () => {
  it('swaps in a renewed token before the current one expires, then keeps renewing', async () => {
    process.env.LOBEHUB_JWT = operationToken(NOW + 4 * HOUR);
    const renewed = [operationToken(NOW + 7 * HOUR), operationToken(NOW + 10 * HOUR)];
    const renew = vi
      .fn()
      .mockResolvedValueOnce({ jwt: renewed[0] })
      .mockResolvedValueOnce({ jwt: renewed[1] });

    const renewal = createOperationTokenRenewal({ operationId: 'op-1', renew });
    expect(renewal.active).toBe(true);

    await vi.advanceTimersByTimeAsync(3 * HOUR - 1);
    expect(renew).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(renew).toHaveBeenCalledWith('op-1');
    expect(process.env.LOBEHUB_JWT).toBe(renewed[0]);

    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(renew).toHaveBeenCalledTimes(2);
    expect(process.env.LOBEHUB_JWT).toBe(renewed[1]);

    renewal.stop();
  });

  it('exposes a 0600 LOBEHUB_JWT_FILE to all spawned agents, refreshes it on renewal, and cleans up on stop', async () => {
    delete process.env[JWT_FILE_ENV];
    const initial = operationToken(NOW + 4 * HOUR);
    const renewed1 = operationToken(NOW + 7 * HOUR);
    const renewed2 = operationToken(NOW + 10 * HOUR);
    process.env.LOBEHUB_JWT = initial;
    const renew = vi
      .fn()
      .mockResolvedValueOnce({ jwt: renewed1 })
      .mockResolvedValueOnce({ jwt: renewed2 });

    const renewal = createOperationTokenRenewal({ operationId: 'op-1', renew });
    const jwtFilePath = renewal.jwtFilePath!;
    expect(jwtFilePath).toBeTruthy();
    expect(process.env[JWT_FILE_ENV]).toBe(jwtFilePath);
    expect(await readFile(jwtFilePath, 'utf8')).toBe(initial);
    expect((await stat(jwtFilePath)).mode & 0o777).toBe(0o600);

    // Simulate a non-Codex agent (e.g. Claude Code) whose process env is frozen at spawn time.
    const frozenChildEnv: NodeJS.ProcessEnv = {
      LOBEHUB_JWT: initial,
      [JWT_FILE_ENV]: process.env[JWT_FILE_ENV],
    };

    try {
      await vi.advanceTimersByTimeAsync(3 * HOUR);
      await vi.waitFor(async () => expect(await readFile(jwtFilePath, 'utf8')).toBe(renewed1));

      // A nested `lh` invocation inherits the frozen env and hydrates from LOBEHUB_JWT_FILE.
      const nestedEnv1: NodeJS.ProcessEnv = { ...frozenChildEnv };
      hydrateJwtFromFile(nestedEnv1);
      expect(nestedEnv1.LOBEHUB_JWT).toBe(renewed1);

      // Explicit opt-out (`LOBEHUB_JWT= lh ...`) still ignores the file.
      const optOutEnv: NodeJS.ProcessEnv = { ...frozenChildEnv, LOBEHUB_JWT: '' };
      hydrateJwtFromFile(optOutEnv);
      expect(optOutEnv.LOBEHUB_JWT).toBe('');

      await vi.advanceTimersByTimeAsync(3 * HOUR);
      await vi.waitFor(async () => expect(await readFile(jwtFilePath, 'utf8')).toBe(renewed2));

      const nestedEnv2: NodeJS.ProcessEnv = { ...frozenChildEnv };
      hydrateJwtFromFile(nestedEnv2);
      expect(nestedEnv2.LOBEHUB_JWT).toBe(renewed2);
    } finally {
      renewal.stop();
    }

    expect(process.env[JWT_FILE_ENV]).toBeUndefined();
    await expect(stat(path.dirname(jwtFilePath))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('restores a preexisting LOBEHUB_JWT_FILE value on stop', async () => {
    process.env[JWT_FILE_ENV] = '/tmp/preexisting-jwt';
    process.env.LOBEHUB_JWT = operationToken(NOW + 4 * HOUR);
    const renewal = createOperationTokenRenewal({ operationId: 'op-1', renew: vi.fn() });
    const jwtFilePath = renewal.jwtFilePath!;

    expect(process.env[JWT_FILE_ENV]).toBe(jwtFilePath);
    expect(jwtFilePath).not.toBe('/tmp/preexisting-jwt');

    renewal.stop();
    expect(process.env[JWT_FILE_ENV]).toBe('/tmp/preexisting-jwt');
    await expect(stat(path.dirname(jwtFilePath))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('hands the renewed token to a running Codex agent through its JWT file', async () => {
    process.env.LOBEHUB_JWT = operationToken(NOW + 4 * HOUR);
    const next = operationToken(NOW + 7 * HOUR);
    const jwtFile = await createCodexJwtFile(process.env.LOBEHUB_JWT);
    const renew = vi.fn().mockResolvedValueOnce({ jwt: next });

    const renewal = createOperationTokenRenewal({ operationId: 'op-1', renew });
    try {
      await vi.advanceTimersByTimeAsync(3 * HOUR);
      expect(renew).toHaveBeenCalledWith('op-1');
      // The rewrite is real file I/O that fake timers do not settle.
      await vi.waitFor(async () => expect(await readFile(jwtFile.path, 'utf8')).toBe(next));
    } finally {
      renewal.stop();
      await jwtFile.cleanup();
    }
  });

  it('retries a transient failure instead of letting the token lapse', async () => {
    process.env.LOBEHUB_JWT = operationToken(NOW + 4 * HOUR);
    const next = operationToken(NOW + 8 * HOUR);
    const renew = vi
      .fn()
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({ jwt: next });

    const renewal = createOperationTokenRenewal({ operationId: 'op-1', renew });
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(renew).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60 * 1000);
    expect(renew).toHaveBeenCalledTimes(2);
    expect(process.env.LOBEHUB_JWT).toBe(next);

    renewal.stop();
  });

  it('stops once the server says the operation can no longer be renewed', async () => {
    process.env.LOBEHUB_JWT = operationToken(NOW + 4 * HOUR);
    const renew = vi.fn().mockRejectedValue({ data: { code: 'CONFLICT' }, message: 'ended' });

    const renewal = createOperationTokenRenewal({ operationId: 'op-1', renew });
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    await vi.advanceTimersByTimeAsync(2 * HOUR);

    expect(renew).toHaveBeenCalledTimes(1);
    renewal.stop();
  });

  it('does not poll a server that has no renewal endpoint', async () => {
    process.env.LOBEHUB_JWT = operationToken(NOW + 4 * HOUR);
    const renew = vi
      .fn()
      .mockRejectedValue({ data: { code: 'NOT_FOUND' }, message: 'No procedure' });

    const renewal = createOperationTokenRenewal({ operationId: 'op-1', renew });
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    await vi.advanceTimersByTimeAsync(2 * HOUR);

    expect(renew).toHaveBeenCalledTimes(1);
    renewal.stop();
  });

  it('leaves a desktop session token to its own refresh flow', async () => {
    delete process.env[JWT_FILE_ENV];
    process.env.LOBEHUB_JWT = token({ exp: Math.floor((NOW + HOUR) / 1000), sub: 'user-1' });
    const renew = vi.fn();

    const renewal = createOperationTokenRenewal({ operationId: 'op-1', renew });
    await vi.advanceTimersByTimeAsync(10 * HOUR);

    expect(renewal.active).toBe(false);
    expect(renewal.jwtFilePath).toBeUndefined();
    expect(process.env[JWT_FILE_ENV]).toBeUndefined();
    expect(renew).not.toHaveBeenCalled();
  });

  it('never renews after the run has stopped it', async () => {
    process.env.LOBEHUB_JWT = operationToken(NOW + 4 * HOUR);
    const renew = vi.fn();

    createOperationTokenRenewal({ operationId: 'op-1', renew }).stop();
    await vi.advanceTimersByTimeAsync(10 * HOUR);

    expect(renew).not.toHaveBeenCalled();
  });
});
