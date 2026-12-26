import type { QuotaLimitReading } from '@lobechat/heterogeneous-agents/quota';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ClaudeLoginReporter,
  type ClaudeLoginReporterOptions,
  type ClaudeLoginSample,
  sampleClaudeLogins,
} from '../claudeLoginReport';

const reading = (capturedAt: number): QuotaLimitReading => ({
  capturedAt,
  limitType: 'session',
  resetsAt: capturedAt + 3_600_000,
  scopeKey: '',
  utilization: 20,
});

const login = (id: string, readings: QuotaLimitReading[] = []): ClaudeLoginSample => ({
  identity: { email: `${id}@example.com`, externalAccountId: id },
  readings,
});

const setup = (samples: ClaudeLoginSample[][]) => {
  const sample = vi.fn(async () => samples.shift() ?? []);
  const ingestSnapshot = vi.fn<ClaudeLoginReporterOptions['ingestSnapshot']>(async () => undefined);
  const syncDeviceLogins = vi.fn<ClaudeLoginReporterOptions['syncDeviceLogins']>(
    async () => undefined,
  );
  const reporter = new ClaudeLoginReporter({
    ingestSnapshot,
    intervalMs: 1000,
    sample,
    syncDeviceLogins,
  });
  return { ingestSnapshot, reporter, sample, syncDeviceLogins };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('ClaudeLoginReporter', () => {
  it('ingests every login with the device id, then syncs the full set', async () => {
    const { ingestSnapshot, reporter, syncDeviceLogins } = setup([
      [login('a', [reading(100)]), login('b')],
    ]);

    await reporter.report({ deviceId: 'dev-1' });
    reporter.stop();

    expect(ingestSnapshot).toHaveBeenCalledTimes(2);
    expect(ingestSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: 'dev-1',
        provider: 'claude-code',
        readings: [reading(100)],
      }),
      undefined,
    );
    expect(syncDeviceLogins).toHaveBeenCalledWith(
      { deviceId: 'dev-1', externalAccountIds: ['a', 'b'], provider: 'claude-code' },
      undefined,
    );
  });

  it('reports periodically and only ingests readings it has not sent', async () => {
    vi.useFakeTimers();
    const { ingestSnapshot, reporter, syncDeviceLogins } = setup([
      [login('a', [reading(100)])],
      [login('a', [reading(100)])],
      [login('a', [reading(100), reading(200)])],
    ]);

    await reporter.report({ deviceId: 'dev-1' });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    reporter.stop();

    expect(ingestSnapshot).toHaveBeenCalledTimes(2);
    expect(ingestSnapshot.mock.calls[1][0].readings).toEqual([reading(200)]);
    expect(syncDeviceLogins).toHaveBeenCalledTimes(3);
  });

  it('clears the device’s logins only after a second empty sample', async () => {
    vi.useFakeTimers();
    const { reporter, syncDeviceLogins } = setup([[login('a')], [], []]);

    await reporter.report({ deviceId: 'dev-1' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(syncDeviceLogins).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    reporter.stop();
    expect(syncDeviceLogins).toHaveBeenLastCalledWith(
      { deviceId: 'dev-1', externalAccountIds: [], provider: 'claude-code' },
      undefined,
    );
  });

  it('retries a failed ingest on the next report and stops after forget', async () => {
    vi.useFakeTimers();
    const { ingestSnapshot, reporter, sample } = setup([[login('a')], [login('a')]]);
    ingestSnapshot.mockRejectedValueOnce(new Error('down'));

    await reporter.report({ deviceId: 'dev-1', workspaceId: 'ws' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(ingestSnapshot).toHaveBeenCalledTimes(2);

    reporter.forget('ws');
    await vi.advanceTimersByTimeAsync(5000);
    expect(sample).toHaveBeenCalledTimes(2);
  });
});

describe('sampleClaudeLogins', () => {
  const quota = (over: object) =>
    ({
      identity: undefined,
      provider: 'claude-code',
      readings: [reading(5)],
      status: 'ok',
      ...over,
    }) as never;

  it('registers a login without readings when its usage call fails or is not tied to it', async () => {
    const accounts = [
      { configDir: null, identity: { externalAccountId: 'a' } },
      { configDir: '/p/b', identity: { externalAccountId: 'b' } },
      { configDir: '/p/c', identity: { externalAccountId: 'c' } },
    ];
    const samples = await sampleClaudeLogins({
      getQuota: async ({ configDir }) => {
        if (configDir === '/p/b') throw new Error('offline');
        if (configDir === '/p/c') return quota({ identity: null });
        return quota({ identity: { externalAccountId: 'a' } });
      },
      listLogins: async () => accounts,
    });

    expect(samples.map((s) => [s.identity.externalAccountId, s.readings.length])).toEqual([
      ['a', 1],
      ['b', 0],
      ['c', 0],
    ]);
  });
});
