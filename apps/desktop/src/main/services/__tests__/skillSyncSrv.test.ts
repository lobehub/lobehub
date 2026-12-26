import type * as Fs from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type App } from '@/core/App';

import SkillSyncService from '../skillSyncSrv';

const { execEmbeddedCli, watch } = vi.hoisted(() => ({ execEmbeddedCli: vi.fn(), watch: vi.fn() }));

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof Fs>()),
  watch,
}));
vi.mock('@/controllers/RemoteServerConfigCtr', () => ({ default: class {} }));
vi.mock('@/modules/embeddedCli', () => ({
  execEmbeddedCli,
  withEmbeddedCliSession: async (_app: App, use: (env: NodeJS.ProcessEnv) => Promise<unknown>) =>
    use({ LOBEHUB_JWT: 'token', LOBEHUB_WORKSPACE_ID: 'inherited' }),
}));

const jwt = (sub: string) =>
  ['{"alg":"none"}', JSON.stringify({ sub }), '']
    .map((part) => Buffer.from(part).toString('base64url'))
    .join('.');

describe('SkillSyncService', () => {
  let accounts: string[];
  let broadcast: ReturnType<typeof vi.fn>;
  let onChange: (() => void) | undefined;
  let service: SkillSyncService;
  let userId: string;

  const commands = () => execEmbeddedCli.mock.calls.map(([args]) => args.join(' '));

  beforeEach(() => {
    vi.useFakeTimers();
    accounts = [];
    userId = 'alice';
    broadcast = vi.fn();
    onChange = undefined;
    execEmbeddedCli.mockReset().mockResolvedValue('[]');
    watch.mockReset().mockImplementation((_root, _options, listener) => {
      onChange = listener;
      return { close: vi.fn(), on: vi.fn() };
    });
    service = new SkillSyncService({
      browserManager: { broadcastToAllWindows: broadcast },
      getController: () => ({
        getAccessToken: async () => jwt(userId),
        getRemoteServerUrl: async () => 'https://lobe.test',
      }),
      storeManager: {
        get: () => accounts,
        set: (_key: string, value: string[]) => (accounts = value),
      },
    } as unknown as App);
  });

  afterEach(() => {
    service.destroy();
    vi.useRealTimers();
  });

  it('runs nothing by itself until the switch is on, then follows changes and the clock', async () => {
    service.start();
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(commands()).toEqual([]);

    await service.setAutoSync(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(commands()).toEqual(['skill sync --json --include-new']);
    expect(execEmbeddedCli.mock.calls[0][1].env.LOBEHUB_WORKSPACE_ID).toBe('personal');
    expect(broadcast).toHaveBeenCalledWith('skillSyncUpdated', undefined);

    // Several writes of one edit are one run.
    onChange!();
    await vi.advanceTimersByTimeAsync(10_000);
    onChange!();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(commands()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(commands()).toHaveLength(2);

    await service.setAutoSync(false);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(commands()).toHaveLength(2);
  });

  it('keeps the switch per account', async () => {
    await service.setAutoSync(true);
    await vi.advanceTimersByTimeAsync(0);
    expect((await service.getSnapshot()).autoSync).toBe(true);

    userId = 'bob';
    execEmbeddedCli.mockClear();
    expect((await service.getSnapshot()).autoSync).toBe(false);
    service.start();
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(commands()).toEqual(['skill status --json']);
  });

  it('reports what a run left behind until the person settles it', async () => {
    const blocked = { action: 'blocked', code: 'credentials', files: ['.env'], name: 'deploy' };
    // The CLI exits with 1 when a skill needs a decision, and still prints its report.
    execEmbeddedCli.mockRejectedValueOnce(
      Object.assign(new Error('Command failed'), { stdout: JSON.stringify([blocked]) }),
    );
    await service.setAutoSync(true);
    await vi.advanceTimersByTimeAsync(0);
    expect((await service.getSnapshot()).problems).toEqual([blocked]);

    execEmbeddedCli.mockResolvedValueOnce(JSON.stringify([{ action: 'pushed', name: 'deploy' }]));
    await service.upload({ allowSecrets: true, dirs: ['/skills/deploy'] });
    expect(commands()).toContain('skill push --json --allow-secrets -- /skills/deploy');
    expect((await service.getSnapshot()).problems).toEqual([]);
  });

  it('says why a run failed in the CLI’s own words, and does not retry at once', async () => {
    execEmbeddedCli.mockRejectedValueOnce(
      Object.assign(new Error('Command failed: lh skill sync'), {
        stderr: '\u001B[31m[ERROR]\u001B[39m This server does not support syncing skills yet\n',
        stdout: '',
      }),
    );
    await service.setAutoSync(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(await service.getSnapshot()).toMatchObject({
      lastError: 'This server does not support syncing skills yet',
    });
    expect(commands()).toHaveLength(2);

    // The page retries by turning the switch on again.
    await service.setAutoSync(true);
    await vi.advanceTimersByTimeAsync(0);
    expect((await service.getSnapshot()).lastError).toBeUndefined();
    expect(commands().filter((command) => command.startsWith('skill sync'))).toHaveLength(2);
  });

  it('never turns an empty selection into every linked skill', async () => {
    expect(await service.upload({ dirs: [] })).toEqual([]);
    expect(await service.download({ ids: [] })).toEqual([]);
    expect(commands()).toEqual([]);
  });
});
