import type { CodexQuotaSnapshot, QuotaLimitReading } from '@lobechat/heterogeneous-agents/quota';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CodexLoginReporter, type CodexLoginReporterOptions } from '../codexLoginReport';

const reading = (capturedAt: number, over: Partial<QuotaLimitReading> = {}): QuotaLimitReading => ({
  capturedAt,
  limitType: 'session',
  resetsAt: capturedAt + 3_600_000,
  scopeKey: '',
  utilization: 20,
  ...over,
});

const snapshot = (
  externalAccountId: string | null,
  readings: QuotaLimitReading[] = [],
  status: CodexQuotaSnapshot['status'] = 'ok',
): CodexQuotaSnapshot => ({
  error: status === 'ok' ? null : 'failed',
  identity: externalAccountId ? { email: 'a@example.com', externalAccountId } : null,
  provider: 'codex',
  readings,
  session: null,
  status,
  updatedAt: 0,
  weekly: null,
});

const setup = (samples: CodexQuotaSnapshot[]) => {
  const sample = vi.fn(async () => samples.shift() ?? snapshot(null));
  const ingestSnapshot = vi.fn<CodexLoginReporterOptions['ingestSnapshot']>(async () => undefined);
  const syncDeviceLogins = vi.fn<CodexLoginReporterOptions['syncDeviceLogins']>(
    async () => undefined,
  );
  const reporter = new CodexLoginReporter({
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

describe('CodexLoginReporter', () => {
  it('ingests the login with its device and records it as the device’s only Codex login', async () => {
    const { ingestSnapshot, reporter, syncDeviceLogins } = setup([
      snapshot('acc-1', [reading(100)]),
    ]);

    await reporter.report({ deviceId: 'dev-1' });
    reporter.stop();

    expect(ingestSnapshot).toHaveBeenCalledWith(
      {
        deviceId: 'dev-1',
        identity: { email: 'a@example.com', externalAccountId: 'acc-1' },
        provider: 'codex',
        readings: [reading(100)],
      },
      undefined,
    );
    expect(syncDeviceLogins).toHaveBeenCalledWith(
      { deviceId: 'dev-1', externalAccountIds: ['acc-1'], provider: 'codex' },
      undefined,
    );
    expect(ingestSnapshot.mock.invocationCallOrder[0]).toBeLessThan(
      syncDeviceLogins.mock.invocationCallOrder[0],
    );
  });

  it('clears the device’s Codex logins once it holds no ChatGPT login', async () => {
    const { ingestSnapshot, reporter, syncDeviceLogins } = setup([snapshot(null, [], 'error')]);

    await reporter.report({ deviceId: 'dev-1', workspaceId: 'ws-1' });
    reporter.stop();

    expect(ingestSnapshot).not.toHaveBeenCalled();
    expect(syncDeviceLogins).toHaveBeenCalledWith(
      { deviceId: 'dev-1', externalAccountIds: [], provider: 'codex' },
      'ws-1',
    );
  });

  it('keeps a reported login through one sample that read no identity', async () => {
    const { reporter, syncDeviceLogins } = setup([
      snapshot('acc-1'),
      snapshot(null),
      snapshot(null),
    ]);

    await reporter.report({ deviceId: 'dev-1' });
    // `auth.json` mid-rewrite: not yet evidence of a sign-out.
    await reporter.tick();
    expect(syncDeviceLogins).toHaveBeenCalledTimes(1);

    await reporter.tick();
    reporter.stop();
    expect(syncDeviceLogins).toHaveBeenLastCalledWith(
      { deviceId: 'dev-1', externalAccountIds: [], provider: 'codex' },
      undefined,
    );
  });

  it('drops a connection that closed instead of writing to it', async () => {
    const isActive = vi.fn((target: { workspaceId?: string }) => target.workspaceId !== 'ws-gone');
    const syncDeviceLogins = vi.fn<CodexLoginReporterOptions['syncDeviceLogins']>(
      async () => undefined,
    );
    const reporter = new CodexLoginReporter({
      ingestSnapshot: vi.fn(async () => undefined),
      isActive,
      sample: vi.fn(async () => snapshot('acc-1')),
      syncDeviceLogins,
    });

    await reporter.report({ deviceId: 'dev-1' });
    await reporter.report({ deviceId: 'dev-ws', workspaceId: 'ws-gone' });
    syncDeviceLogins.mockClear();

    await reporter.tick();
    await reporter.tick();
    reporter.stop();

    expect(syncDeviceLogins.mock.calls.map(([input]) => input.deviceId)).toEqual([
      'dev-1',
      'dev-1',
    ]);
    // Forgotten after the first check, so it is not asked about again.
    expect(isActive.mock.calls.filter(([target]) => target.workspaceId)).toHaveLength(1);
  });

  it('still registers the login when its limits could not be read', async () => {
    const { ingestSnapshot, reporter } = setup([snapshot('acc-1', [reading(100)], 'error')]);

    await reporter.report({ deviceId: 'dev-1' });
    reporter.stop();

    expect(ingestSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ readings: [] }),
      undefined,
    );
  });

  it('does not ingest a cached sample twice but keeps the login fresh', async () => {
    const cached = snapshot('acc-1', [reading(100)]);
    const { ingestSnapshot, reporter, syncDeviceLogins } = setup([
      cached,
      cached,
      snapshot('acc-1', [reading(100), reading(200, { scopeKey: 'codex_other' })]),
    ]);

    await reporter.report({ deviceId: 'dev-1' });
    await reporter.tick();
    await reporter.tick();
    reporter.stop();

    expect(ingestSnapshot).toHaveBeenCalledTimes(2);
    expect(ingestSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ readings: [reading(200, { scopeKey: 'codex_other' })] }),
      undefined,
    );
    expect(syncDeviceLogins).toHaveBeenCalledTimes(3);
  });

  it('reports one sample to every connection on the interval until forgotten', async () => {
    vi.useFakeTimers();
    const { reporter, sample, syncDeviceLogins } = setup([
      snapshot('acc-1'),
      snapshot('acc-1'),
      snapshot('acc-1'),
    ]);

    await reporter.report({ deviceId: 'dev-1' });
    await reporter.report({ deviceId: 'dev-ws', workspaceId: 'ws-1' });
    syncDeviceLogins.mockClear();

    await vi.advanceTimersByTimeAsync(1000);
    expect(sample).toHaveBeenCalledTimes(3);
    expect(syncDeviceLogins.mock.calls.map(([input, ws]) => [input.deviceId, ws])).toEqual([
      ['dev-1', undefined],
      ['dev-ws', 'ws-1'],
    ]);

    reporter.forget('ws-1');
    reporter.forget();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sample).toHaveBeenCalledTimes(3);
  });

  it('swallows sampling and server failures', async () => {
    const warn = vi.fn();
    const reporter = new CodexLoginReporter({
      ingestSnapshot: vi.fn(async () => {
        throw new Error('offline');
      }),
      logger: { warn },
      sample: vi.fn(async () => snapshot('acc-1', [reading(100)])),
      syncDeviceLogins: vi.fn(async () => undefined),
    });

    await expect(reporter.report({ deviceId: 'dev-1' })).resolves.toBeUndefined();
    reporter.stop();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('offline'));
  });
});
