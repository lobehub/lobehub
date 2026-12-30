import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../utils/logger';
import { registerDeviceWakeCommand, WAKE_POLL_INTERVAL_MS } from './deviceWake';

const MANAGED = 'managed-cloud-device';

const { mockClient, mockPersonalClient } = vi.hoisted(() => ({
  mockClient: {
    device: {
      listDevices: { query: vi.fn() },
      wakeManagedDevice: { mutate: vi.fn() },
    },
  },
  mockPersonalClient: {
    device: {
      listDevices: { query: vi.fn() },
      wakeManagedDevice: { mutate: vi.fn() },
    },
  },
}));

vi.mock('../api/client', () => ({
  getPersonalTrpcClient: vi.fn(async () => mockPersonalClient),
  getTrpcClient: vi.fn(async () => mockClient),
}));
// Each poll's wait moves the fake clock instead of waiting for real.
vi.mock('node:timers/promises', () => ({
  setTimeout: vi.fn(async (ms: number) => {
    vi.advanceTimersByTime(ms);
  }),
}));
vi.mock('../api/workspaceRef', () => ({
  resolveWorkspaceRef: vi.fn(async (ref?: string) => (ref ? `ws-${ref}` : undefined)),
}));

const cloudRow = (overrides: Record<string, unknown> = {}) => ({
  deviceId: 'cloud-1',
  identitySource: MANAGED,
  managedPhase: 'suspended',
  online: false,
  scope: 'personal',
  ...overrides,
});

describe('device wake', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  const run = async (...args: string[]) => {
    const program = new Command();
    program.exitOverride();
    registerDeviceWakeCommand(program.command('device'));
    await program.parseAsync(['node', 'test', 'device', 'wake', ...args]);
  };

  const printed = () => consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
  const errors = () => errorSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');

  beforeEach(() => {
    vi.stubEnv('LOBEHUB_WORKSPACE_ID', 'personal');
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(log, 'error').mockImplementation(() => {});
    for (const c of [mockClient, mockPersonalClient]) {
      c.device.listDevices.query.mockReset();
      c.device.wakeManagedDevice.mutate.mockReset().mockResolvedValue({ success: true });
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    exitSpy.mockRestore();
    consoleSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('wakes a sleeping cloud device and waits until it is online', async () => {
    vi.useFakeTimers();
    mockClient.device.listDevices.query
      .mockResolvedValueOnce([cloudRow()])
      .mockResolvedValueOnce([cloudRow({ managedPhase: 'waking' })])
      .mockResolvedValueOnce([cloudRow({ managedPhase: 'running', online: true })]);

    await run('cloud-1');

    expect(mockClient.device.wakeManagedDevice.mutate).toHaveBeenCalledWith({
      deviceId: 'cloud-1',
    });
    expect(mockClient.device.listDevices.query).toHaveBeenCalledTimes(3);
    expect(printed()).toContain('is online');
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('returns after the wake is accepted with --no-wait', async () => {
    mockClient.device.listDevices.query.mockResolvedValue([cloudRow()]);

    await run('cloud-1', '--no-wait', '--json');

    expect(mockClient.device.wakeManagedDevice.mutate).toHaveBeenCalledTimes(1);
    expect(mockClient.device.listDevices.query).toHaveBeenCalledTimes(1);
    expect(JSON.parse(consoleSpy.mock.calls.at(-1)![0])).toEqual({
      deviceId: 'cloud-1',
      status: 'starting',
    });
  });

  it('exits non-zero when the device is not online before the timeout', async () => {
    vi.useFakeTimers();
    mockClient.device.listDevices.query.mockResolvedValue([cloudRow({ managedPhase: 'waking' })]);

    await run('cloud-1', '--timeout', '6');

    // Two polls fit in six seconds.
    expect(mockClient.device.listDevices.query).toHaveBeenCalledTimes(
      1 + 6000 / WAKE_POLL_INTERVAL_MS,
    );
    expect(errors()).toContain('not online after 6s');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('does not send a wake to a device that is already online', async () => {
    mockClient.device.listDevices.query.mockResolvedValue([cloudRow({ online: true })]);

    await run('cloud-1', '--json');

    expect(mockClient.device.wakeManagedDevice.mutate).not.toHaveBeenCalled();
    expect(JSON.parse(consoleSpy.mock.calls.at(-1)![0])).toEqual({
      deviceId: 'cloud-1',
      status: 'already_online',
    });
  });

  it('refuses a device that is not a cloud device', async () => {
    mockClient.device.listDevices.query.mockResolvedValue([
      { deviceId: 'laptop', identitySource: null, online: false, scope: 'personal' },
    ]);

    await run('laptop');

    expect(mockClient.device.wakeManagedDevice.mutate).not.toHaveBeenCalled();
    expect(errors()).toContain('not a cloud device');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('refuses a cloud device in a phase that cannot be woken', async () => {
    mockClient.device.listDevices.query.mockResolvedValue([cloudRow({ managedPhase: 'failed' })]);

    await run('cloud-1');

    expect(mockClient.device.wakeManagedDevice.mutate).not.toHaveBeenCalled();
    expect(errors()).toContain('is failed and cannot be woken');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('reports an unknown device', async () => {
    mockClient.device.listDevices.query.mockResolvedValue([]);

    await run('missing');

    expect(errors()).toContain('"missing" was not found');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('explains a refusal for lack of device time', async () => {
    mockClient.device.listDevices.query.mockResolvedValue([cloudRow()]);
    mockClient.device.wakeManagedDevice.mutate.mockRejectedValue(
      new Error('MANAGED_DEVICE_FUNDS_EXHAUSTED'),
    );

    await run('cloud-1');

    expect(errors()).toContain('No cloud machine runtime left');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('wakes a personal device listed under a workspace context through a personal client', async () => {
    mockClient.device.listDevices.query.mockResolvedValue([cloudRow({ scope: 'personal' })]);

    await run('cloud-1', '--workspace', 'acme', '--no-wait');

    // --workspace narrows to the workspace pool, so the personal row is not found.
    expect(errors()).toContain('was not found');

    vi.stubEnv('LOBEHUB_WORKSPACE_ID', 'ws-ambient');
    errorSpy.mockClear();
    await run('cloud-1', '--no-wait');

    expect(mockPersonalClient.device.wakeManagedDevice.mutate).toHaveBeenCalledWith({
      deviceId: 'cloud-1',
    });
    expect(mockClient.device.wakeManagedDevice.mutate).not.toHaveBeenCalled();
  });

  it('wakes a workspace device through the workspace client', async () => {
    mockClient.device.listDevices.query.mockResolvedValue([cloudRow({ scope: 'workspace' })]);

    await run('cloud-1', '--workspace', 'acme', '--no-wait');

    expect(mockClient.device.wakeManagedDevice.mutate).toHaveBeenCalledWith({
      deviceId: 'cloud-1',
    });
    expect(mockPersonalClient.device.wakeManagedDevice.mutate).not.toHaveBeenCalled();
  });
});
