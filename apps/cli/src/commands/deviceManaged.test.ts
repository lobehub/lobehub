import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../utils/logger';
import {
  normalizeCpuQuantity,
  normalizeMemoryQuantity,
  parseStorageGiB,
  registerDeviceManagedCommands,
} from './deviceManaged';

const MANAGED = 'managed-cloud-device';
const DEV_UUID = '11111111-1111-4111-8111-111111111111';

const { mockClient, mockManagedApi, mockPersonalClient, mockPersonalManagedApi } = vi.hoisted(
  () => {
    const makeManaged = () => ({
      createCloudDevice: { mutate: vi.fn() },
      getCloudDeviceAvailability: { query: vi.fn() },
      getCloudDeviceOptions: { query: vi.fn() },
      getCloudDeviceResizeOptions: { query: vi.fn() },
      getCloudDeviceUsageSummary: { query: vi.fn() },
      resizeCloudDevice: { mutate: vi.fn() },
    });
    return {
      mockClient: { device: { listDevices: { query: vi.fn() } } },
      mockManagedApi: makeManaged(),
      mockPersonalClient: { device: { listDevices: { query: vi.fn() } } },
      mockPersonalManagedApi: makeManaged(),
    };
  },
);

vi.mock('../api/client', () => ({
  getPersonalTrpcClient: vi.fn(async () => mockPersonalClient),
  getTrpcClient: vi.fn(async () => mockClient),
}));
vi.mock('../api/managedDevice', () => ({
  getManagedDeviceApi: vi.fn(async () => mockManagedApi),
  getPersonalManagedDeviceApi: vi.fn(async () => mockPersonalManagedApi),
}));
vi.mock('../api/workspaceRef', () => ({
  resolveWorkspaceRef: vi.fn(async (ref?: string) => (ref ? `ws-${ref}` : undefined)),
}));
vi.mock('node:timers/promises', () => ({
  setTimeout: vi.fn(async () => {}),
}));

const sampleOptions = {
  available: true as const,
  data: {
    canCreate: true,
    compute: {
      customBounds: { maxCpu: 16, maxMemoryGiB: 32, minCpu: 1, minMemoryGiB: 2 },
      presets: [
        {
          allowed: true,
          cpuCores: 2,
          hourlyUsd: 0.05,
          id: 'small',
          memoryGiB: 4,
          reasons: [],
          storageGiB: 20,
        },
        {
          allowed: true,
          cpuCores: 4,
          hourlyUsd: 0.1,
          id: 'medium',
          memoryGiB: 8,
          reasons: [],
          storageGiB: 30,
        },
        {
          allowed: true,
          cpuCores: 8,
          hourlyUsd: 0.2,
          id: 'large',
          memoryGiB: 16,
          reasons: [],
          storageGiB: 40,
        },
      ],
    },
    deviceClasses: [
      { allowed: true, displayName: 'Elastic Linux', name: 'linux-elastic', reasons: [] },
    ],
    fundsExhausted: false,
    nextDeviceNumber: 3,
    quota: { activeCount: 1, maxConcurrent: 3, maxDevices: 5, runningCount: 1 },
  },
  success: true as const,
};

describe('quantity parsers', () => {
  it('normalizes CPU, memory, and storage quantities', () => {
    expect(normalizeCpuQuantity('4')).toBe('4');
    expect(normalizeCpuQuantity('4000m')).toBe('4000m');
    expect(normalizeMemoryQuantity('4096')).toBe('4096Mi');
    expect(normalizeMemoryQuantity('8Gi')).toBe('8Gi');
    expect(normalizeMemoryQuantity('1.5G')).toBe('1536Mi');
    expect(parseStorageGiB('60')).toBe(60);
    expect(parseStorageGiB('60Gi')).toBe(60);
  });
});

describe('device create / resize / options', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;

  const run = async (...args: string[]) => {
    const program = new Command();
    program.exitOverride();
    registerDeviceManagedCommands(program.command('device'));
    await program.parseAsync(['node', 'test', 'device', ...args]);
  };

  const printed = () => consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
  const errors = () => errorSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');

  beforeEach(() => {
    vi.stubEnv('LOBEHUB_WORKSPACE_ID', '');
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('EXIT');
    }) as any);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(log, 'error').mockImplementation(() => {});
    for (const c of [mockClient, mockPersonalClient]) {
      c.device.listDevices.query.mockReset();
    }
    for (const api of [mockManagedApi, mockPersonalManagedApi]) {
      api.createCloudDevice.mutate.mockReset();
      api.getCloudDeviceOptions.query.mockReset().mockResolvedValue(sampleOptions);
      api.getCloudDeviceResizeOptions.query.mockReset();
      api.resizeCloudDevice.mutate.mockReset();
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('creates a personal cloud device with custom cpu/memory and waits until online', async () => {
    mockPersonalManagedApi.createCloudDevice.mutate.mockResolvedValue({
      data: { deviceId: DEV_UUID, friendlyName: 'Eval Box' },
      message: 'Created',
      success: true,
    });
    mockPersonalClient.device.listDevices.query
      .mockResolvedValueOnce([
        { deviceId: DEV_UUID, identitySource: MANAGED, online: false, scope: 'personal' },
      ])
      .mockResolvedValueOnce([
        { deviceId: DEV_UUID, identitySource: MANAGED, online: true, scope: 'personal' },
      ]);

    await run('create', '--name', 'Eval Box', '--cpu', '4', '--memory', '8192', '--json');

    expect(mockPersonalManagedApi.createCloudDevice.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceClass: 'linux-elastic',
        displayName: 'Eval Box',
        limits: { cpu: '4', memory: '8192Mi' },
        scope: 'personal',
      }),
    );
    const out = JSON.parse(printed());
    expect(out.deviceId).toBe(DEV_UUID);
    expect(out.status).toBe('online');
  });

  it('auto-fills name and preset from options and returns immediately with --no-wait', async () => {
    mockManagedApi.createCloudDevice.mutate.mockResolvedValue({
      data: { deviceId: DEV_UUID, friendlyName: 'Cloud Device #3' },
      message: 'Created',
      success: true,
    });

    await run('create', '--workspace', 'lobehub', '--no-wait', '--json');

    expect(mockManagedApi.createCloudDevice.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceClass: 'linux-elastic',
        displayName: 'Cloud Device #3',
        scope: 'workspace',
        size: 'small',
        visibility: 'public',
      }),
    );
    const out = JSON.parse(printed());
    expect(out.status).toBe('provisioning');
    expect(out.scope).toBe('workspace');
  });

  it('expands extra storage via resizeCloudDevice when --storage and --yes are passed to create', async () => {
    mockPersonalManagedApi.createCloudDevice.mutate.mockResolvedValue({
      data: { deviceId: DEV_UUID, friendlyName: 'Big Disk' },
      message: 'Created',
      success: true,
    });
    mockPersonalManagedApi.getCloudDeviceResizeOptions.query.mockResolvedValue({
      data: {
        codingPlanLocked: false,
        current: {
          cpuCores: 8,
          deviceClass: 'linux-elastic',
          memoryGiB: 16,
          preset: 'large',
          storageGiB: 40,
        },
        customBounds: { maxCpu: 16, maxMemoryGiB: 32, minCpu: 1, minMemoryGiB: 2 },
        presets: sampleOptions.data.compute.presets,
        storage: { maxGiB: 200 },
      },
      success: true,
    });
    mockPersonalManagedApi.resizeCloudDevice.mutate.mockResolvedValue({
      data: {
        deviceId: DEV_UUID,
        limits: { cpu: '8', memory: '16Gi', storage: '60Gi' },
        size: 'large',
      },
      message: 'Resized',
      success: true,
    });

    await run(
      'create',
      '--name',
      'Big Disk',
      '--size',
      'large',
      '--storage',
      '60Gi',
      '--yes',
      '--no-wait',
      '--json',
    );

    expect(mockPersonalManagedApi.resizeCloudDevice.mutate).toHaveBeenCalledWith({
      deviceId: DEV_UUID,
      extraStorageGiB: 20,
      scope: 'personal',
      size: 'large',
      storageGiB: 60,
    });
  });

  it('resizes disk-only by preserving current compute preset', async () => {
    mockClient.device.listDevices.query.mockResolvedValue([
      {
        deviceId: DEV_UUID,
        friendlyName: 'Eval Box',
        identitySource: MANAGED,
        online: true,
        scope: 'personal',
      },
    ]);
    mockManagedApi.getCloudDeviceResizeOptions.query.mockResolvedValue({
      data: {
        codingPlanLocked: false,
        current: {
          cpuCores: 4,
          deviceClass: 'linux-elastic',
          memoryGiB: 8,
          preset: 'medium',
          storageGiB: 30,
        },
        customBounds: { maxCpu: 16, maxMemoryGiB: 32, minCpu: 1, minMemoryGiB: 2 },
        presets: sampleOptions.data.compute.presets,
        storage: { maxGiB: 200 },
      },
      success: true,
    });
    mockManagedApi.resizeCloudDevice.mutate.mockResolvedValue({
      data: {
        deviceId: DEV_UUID,
        limits: { cpu: '4', memory: '8Gi', storage: '60Gi' },
        size: 'medium',
      },
      message: 'Resized',
      success: true,
    });

    await run('resize', DEV_UUID, '--storage', '60Gi', '--yes', '--json');

    expect(mockManagedApi.resizeCloudDevice.mutate).toHaveBeenCalledWith({
      deviceId: DEV_UUID,
      extraStorageGiB: 30,
      scope: 'personal',
      size: 'medium',
      storageGiB: 60,
    });
    expect(JSON.parse(printed()).limits.storage).toBe('60Gi');
  });

  it('rejects mutually exclusive --size and --cpu/--memory', async () => {
    await expect(run('create', '--size', 'large', '--cpu', '4', '--memory', '8Gi')).rejects.toThrow(
      'EXIT',
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errors()).toContain('not both');
  });

  it('preserves generated requestId in timeout error guidance when --request-id is omitted', async () => {
    mockPersonalManagedApi.createCloudDevice.mutate.mockRejectedValue(
      new Error('MANAGED_DEVICE_CREATE_TIMEOUT'),
    );

    await expect(run('create', '--name', 'Timeout Box', '--size', 'small')).rejects.toThrow('EXIT');

    const sentRequestId =
      mockPersonalManagedApi.createCloudDevice.mutate.mock.calls[0][0].requestId;
    expect(sentRequestId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(errors()).toContain(`--request-id ${sentRequestId}`);
  });

  it('prints options as JSON', async () => {
    await run('options', '--json');
    const out = JSON.parse(printed());
    expect(out.available).toBe(true);
    expect(out.data.nextDeviceNumber).toBe(3);
  });
});
