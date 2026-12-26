import * as childProcess from 'node:child_process';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchAntigravityQuota, parseAntigravityQuota } from './quotaSampler';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('../../spawn/resolveCliCommand', () => ({
  resolveHeteroSpawnCommand: vi.fn(async () => ({ command: '/bin/agy', pathEnv: '/resolved/bin' })),
}));
vi.mock('../../spawn/cliSpawn', () => ({
  resolveCliSpawnPlan: vi.fn(async (command: string, args: string[]) => ({ args, command })),
}));

const envelope = (buckets: unknown[] = []) => ({
  command: { data: { groups: [{ buckets, name: 'Gemini' }] }, name: 'usage' },
  status: 'SUCCESS',
});
const bucket = {
  id: 'gemini-weekly',
  name: 'Weekly',
  remaining_fraction: 0.939,
  reset_time: '2026-11-06T02:52:08Z',
  window: 'weekly',
};
const respond = (stdout: string, error: Error | null = null) =>
  vi.mocked(childProcess.execFile).mockImplementationOnce(((...args: unknown[]) => {
    const callback = args.at(-1) as (
      error: Error | null,
      result: { stderr: string; stdout: string },
    ) => void;
    callback(error, { stderr: '', stdout });
    return {} as childProcess.ChildProcess;
  }) as typeof childProcess.execFile);

describe('Antigravity quota sampler', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    vi.mocked(childProcess.execFile).mockReset();
    vi.unstubAllEnvs();
  });

  it('uses the same local authentication environment when probing service quota', async () => {
    vi.stubEnv('LOBEHUB_CONNECT_SERVICE', '1');
    vi.stubEnv('SSH_TTY', '/dev/pts/1');
    vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/1000/bus');
    respond(JSON.stringify(envelope()));

    await expect(fetchAntigravityQuota()).resolves.toMatchObject({ status: 'ok' });

    const subprocessEnv = vi.mocked(childProcess.execFile).mock.calls[0][2]?.env;
    expect(subprocessEnv).not.toHaveProperty('SSH_TTY');
    expect(subprocessEnv?.DBUS_SESSION_BUS_ADDRESS).toBe('unix:path=/run/user/1000/bus');
  });

  it('preserves native groups and bucket ids without rolling expired readings to full', () => {
    expect(parseAntigravityQuota(envelope([bucket]))).toEqual([
      {
        buckets: [
          {
            disabled: false,
            id: bucket.id,
            name: 'Weekly',
            remainingAmount: null,
            remainingFraction: 0.939,
            resetsAt: Date.parse(bucket.reset_time),
            window: 'weekly',
          },
        ],
        name: 'Gemini',
      },
    ]);
    expect(
      parseAntigravityQuota(envelope([{ ...bucket, remaining_fraction: 0.5 }]))[0].buckets[0]
        .remainingFraction,
    ).toBe(0.5);
    expect(
      parseAntigravityQuota(envelope([{ ...bucket, remaining_fraction: 0.9 }]))[0].buckets[0]
        .remainingFraction,
    ).toBe(0.9);
  });

  it('treats epoch-zero reset_time on unused buckets as unset rather than expired', () => {
    const groups = parseAntigravityQuota(
      envelope([
        {
          id: '3p-weekly',
          name: 'Weekly Limit Remaining',
          remaining_fraction: 1,
          reset_time: '1970-01-01T00:00:00Z',
          window: 'weekly',
        },
      ]),
    );
    expect(groups[0].buckets[0]).toMatchObject({
      id: '3p-weekly',
      remainingFraction: 1,
      resetsAt: null,
    });
  });

  it('keeps missing percentages unknown, zero distinct, disabled buckets and future window types', () => {
    const groups = parseAntigravityQuota(
      envelope([
        { id: 'unknown', remaining_fraction: 2, reset_time: 'invalid' },
        { id: 'empty', remaining_fraction: 0 },
        { disabled: true, id: 'amount', remaining_amount: 24, window: 'dynamic' },
        { id: 'amount', remaining_fraction: 1 },
        null,
      ]),
    );
    expect(groups[0].buckets).toHaveLength(3);
    expect(groups[0].buckets[0]).toMatchObject({ remainingFraction: null, resetsAt: null });
    expect(groups[0].buckets[1].remainingFraction).toBe(0);
    expect(groups[0].buckets[2]).toMatchObject({
      disabled: true,
      remainingAmount: 24,
      remainingFraction: null,
      window: 'dynamic',
    });
  });

  it.each([
    {},
    { response: '100%', status: 'SUCCESS' },
    { status: 'ERROR' },
    { command: { data: { groups: [] }, name: 'credits' }, status: 'SUCCESS' },
  ])('rejects unsupported payloads instead of presenting zero usage: %j', (payload) => {
    expect(() => parseAntigravityQuota(payload)).toThrow();
  });

  it('queries only the native usage command with a bounded subprocess and caller environment', async () => {
    respond(JSON.stringify(envelope([bucket])));
    const result = await fetchAntigravityQuota({
      command: '/bin/agy',
      env: { AGY_TEST: 'profile', PATH: '/caller/bin' },
    });
    expect(result.status).toBe('ok');
    expect(result.groups[0].buckets[0].remainingFraction).toBe(0.939);
    expect(childProcess.execFile).toHaveBeenCalledTimes(1);
    expect(childProcess.execFile).toHaveBeenCalledWith(
      '/bin/agy',
      ['usage', '--json'],
      expect.objectContaining({
        env: expect.objectContaining({ AGY_TEST: 'profile', PATH: '/caller/bin' }),
        killSignal: 'SIGKILL',
        timeout: 20_000,
        windowsHide: true,
      }),
      expect.any(Function),
    );
  });

  it.each([
    'Error: unknown subcommand: usage',
    'unknown command "usage" for "agy"',
    'flag provided but not defined: -json',
  ])('falls back to the bounded slash command for an older CLI: %s', async (stderr) => {
    respond('', Object.assign(new Error('failed'), { stderr }));
    respond(JSON.stringify(envelope([bucket])));

    const result = await fetchAntigravityQuota({ env: { AGY_TEST: 'profile' } });
    expect(result.groups).toEqual(parseAntigravityQuota(envelope([bucket])));
    expect(vi.mocked(childProcess.execFile).mock.calls.map(([, args]) => args)).toEqual([
      ['usage', '--json'],
      ['-p', '/usage', '--output-format', 'json', '--print-timeout', '15s'],
    ]);
    expect(vi.mocked(childProcess.execFile).mock.calls[1][2]).toMatchObject({
      env: { AGY_TEST: 'profile' },
      timeout: 20_000,
    });
  });

  it('also recognizes a missing usage subcommand in an error envelope', async () => {
    respond(JSON.stringify({ error: 'unknown subcommand: usage', status: 'ERROR' }));
    respond(JSON.stringify(envelope()));
    expect((await fetchAntigravityQuota()).status).toBe('ok');
    expect(childProcess.execFile).toHaveBeenCalledTimes(2);
  });

  it('does not retry a failed fallback', async () => {
    respond('', new Error('unknown command: usage'));
    respond('', new Error('authentication required'));
    expect((await fetchAntigravityQuota()).errorCode).toBe('auth_required');
    expect(childProcess.execFile).toHaveBeenCalledTimes(2);
  });

  it.each([
    [Object.assign(new Error('missing'), { code: 'ENOENT' }), 'cli_not_found'],
    [Object.assign(new Error('timeout'), { killed: true }), 'timeout'],
    [new Error('usage temporarily unavailable'), 'command_failed'],
    [new Error('unknown command: login'), 'command_failed'],
    [Object.assign(new Error('failed'), { stderr: 'authentication required' }), 'auth_required'],
    [
      Object.assign(new Error('killed'), { killed: true, stderr: 'Authentication required.' }),
      'auth_required',
    ],
  ])('classifies process failures without exposing raw stderr', async (error, code) => {
    respond('', error);
    expect(await fetchAntigravityQuota()).toMatchObject({ errorCode: code, groups: [] });
    expect(childProcess.execFile).toHaveBeenCalledTimes(1);
  });

  it('reports old command formats and failed command envelopes', async () => {
    respond('Weekly\t100%');
    expect((await fetchAntigravityQuota()).errorCode).toBe('unsupported_client');
    respond(JSON.stringify({ error: 'authentication required', status: 'ERROR' }));
    expect((await fetchAntigravityQuota()).errorCode).toBe('auth_required');
    respond(JSON.stringify({ error: 'service unavailable', status: 'ERROR' }));
    expect((await fetchAntigravityQuota()).errorCode).toBe('command_failed');
    expect(childProcess.execFile).toHaveBeenCalledTimes(3);
  });
});
