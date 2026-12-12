import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RedisModule from '@/server/modules/Redis';

const { mockCreateRedisWithPrefix, mockGetRedisConfig, mockTryInitializeRedisWithPrefix } =
  vi.hoisted(() => ({
    mockCreateRedisWithPrefix: vi.fn(),
    mockGetRedisConfig: vi.fn(),
    mockTryInitializeRedisWithPrefix: vi.fn(),
  }));

vi.mock('@/envs/redis', () => ({ getRedisConfig: mockGetRedisConfig }));

vi.mock('@/server/modules/Redis', async (importOriginal) => ({
  ...(await importOriginal<typeof RedisModule>()),
  createRedisWithPrefix: mockCreateRedisWithPrefix,
  tryInitializeRedisWithPrefix: mockTryInitializeRedisWithPrefix,
}));

const enabledConfig = {
  enabled: true,
  prefix: 'lobe',
  tls: false,
  url: 'redis://localhost:6379',
};

// `cooldownUntil` lives at module scope, so each test gets a fresh module.
const loadClient = async () => {
  vi.resetModules();
  return await import('./client');
};

beforeEach(() => {
  mockGetRedisConfig.mockReset();
  mockTryInitializeRedisWithPrefix.mockReset();
  mockCreateRedisWithPrefix.mockReset();
});

describe('getRedisServiceClient', () => {
  it('skips Redis entirely when it is disabled', async () => {
    mockGetRedisConfig.mockReturnValue({ enabled: false, prefix: 'lobe', tls: false, url: '' });
    const { getRedisServiceClient } = await loadClient();

    await expect(getRedisServiceClient('sendPathCache')).resolves.toBeNull();
    expect(mockTryInitializeRedisWithPrefix).not.toHaveBeenCalled();
  });

  it('returns the shared client and asks for the bounded timeouts', async () => {
    const provider = { get: vi.fn().mockResolvedValue('value'), set: vi.fn() };
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockResolvedValue(provider);
    const { getRedisServiceClient } = await loadClient();

    const client = await getRedisServiceClient('sendPathCache');
    expect(client).not.toBeNull();
    await expect(client!.get('k')).resolves.toBe('value');

    expect(mockTryInitializeRedisWithPrefix).toHaveBeenCalledWith(
      expect.objectContaining({ commandTimeoutMs: 1000, connectTimeoutMs: 1000 }),
      'lobe:sendPathCache',
    );
  });

  it('keeps REDIS_PREFIX so deployments sharing a Redis do not read each other', async () => {
    mockTryInitializeRedisWithPrefix.mockResolvedValue({ get: vi.fn(), set: vi.fn() });

    mockGetRedisConfig.mockReturnValue({ ...enabledConfig, prefix: 'staging' });
    await (await loadClient()).getRedisServiceClient('sendPathCache');
    mockGetRedisConfig.mockReturnValue({ ...enabledConfig, prefix: 'production' });
    await (await loadClient()).getRedisServiceClient('sendPathCache');

    expect(mockTryInitializeRedisWithPrefix.mock.calls.map(([, prefix]) => prefix)).toEqual([
      'staging:sendPathCache',
      'production:sendPathCache',
    ]);
  });

  it('opens the circuit after a failed acquisition so later sends do not retry', async () => {
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockResolvedValue(null);
    const { getRedisServiceClient } = await loadClient();

    await expect(getRedisServiceClient('sendPathCache')).resolves.toBeNull();
    await expect(getRedisServiceClient('sendPathCache')).resolves.toBeNull();

    expect(mockTryInitializeRedisWithPrefix).toHaveBeenCalledTimes(1);
  });

  it('bounds the wait when acquisition never settles and opens the circuit', async () => {
    vi.useFakeTimers();
    try {
      mockGetRedisConfig.mockReturnValue(enabledConfig);
      mockTryInitializeRedisWithPrefix.mockReturnValue(new Promise(() => {}));
      const { getRedisServiceClient } = await loadClient();

      const pending = getRedisServiceClient('sendPathCache');
      await vi.advanceTimersByTimeAsync(1500);
      await expect(pending).resolves.toBeNull();

      await expect(getRedisServiceClient('sendPathCache')).resolves.toBeNull();
      expect(mockTryInitializeRedisWithPrefix).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens the circuit when a command on the memoized client fails', async () => {
    // Redis can go down after the provider is memoized; acquisition would keep
    // returning it, so the command failure itself must trip the cooldown.
    const provider = {
      get: vi.fn().mockRejectedValue(new Error('redis down')),
      set: vi.fn(),
    };
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockResolvedValue(provider);
    const { getRedisServiceClient } = await loadClient();

    const client = await getRedisServiceClient('sendPathCache');
    expect(client).not.toBeNull();
    await expect(client!.get('k')).rejects.toThrow('redis down');

    await expect(getRedisServiceClient('sendPathCache')).resolves.toBeNull();
    expect(mockTryInitializeRedisWithPrefix).toHaveBeenCalledTimes(1);
  });

  it('keeps the circuit closed when Redis answers a command with an error', async () => {
    const provider = {
      eval: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('ERR script'), { name: 'ReplyError' })),
    };
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockResolvedValue(provider);
    const { getRedisServiceClient } = await loadClient();

    const client = await getRedisServiceClient('sendPathCache');
    await expect(client!.eval('return 1', 0)).rejects.toThrow('ERR script');

    await expect(getRedisServiceClient('sendPathCache')).resolves.not.toBeNull();
  });

  it('prefixes each key scope with its mapped namespace under REDIS_PREFIX', async () => {
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockResolvedValue({ get: vi.fn(), set: vi.fn() });
    const { getRedisServiceClient } = await loadClient();

    await getRedisServiceClient('agentSignal');

    expect(mockTryInitializeRedisWithPrefix).toHaveBeenCalledWith(
      expect.anything(),
      'lobe:agent-signal',
    );
  });

  it('keeps one scope serving while another scope is cooling down', async () => {
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockImplementation(async (_config, prefix: string) =>
      prefix === 'lobe:sendPathCache' ? null : { get: vi.fn(), set: vi.fn() },
    );
    const { getRedisServiceClient } = await loadClient();

    await expect(getRedisServiceClient('sendPathCache')).resolves.toBeNull();
    await expect(getRedisServiceClient('agentSignal')).resolves.not.toBeNull();
  });
});

describe('getPatientRedisServiceClient', () => {
  it('waits longer per command, on the same keys, and ignores an open circuit', async () => {
    const patient = { eval: vi.fn() };
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockResolvedValue(null); // trips the shared circuit
    mockCreateRedisWithPrefix.mockResolvedValue(patient);
    const { getPatientRedisServiceClient, getRedisServiceClient } = await loadClient();

    await expect(getRedisServiceClient('agentTrace')).resolves.toBeNull();
    await expect(getRedisServiceClient('agentTrace')).resolves.toBeNull(); // cooling down

    await expect(getPatientRedisServiceClient('agentTrace')).resolves.toBe(patient);
    expect(mockCreateRedisWithPrefix).toHaveBeenCalledWith(
      expect.objectContaining({ commandTimeoutMs: 4000 }),
      'lobe:agentTrace',
    );
    // Shared across reads, not one connection per finish.
    await getPatientRedisServiceClient('agentTrace');
    expect(mockCreateRedisWithPrefix).toHaveBeenCalledTimes(1);
  });

  it('answers null when Redis is disabled, and retries a failed connect next time', async () => {
    mockGetRedisConfig.mockReturnValue({ enabled: false, prefix: 'lobe', tls: false, url: '' });
    const { getPatientRedisServiceClient } = await loadClient();
    await expect(getPatientRedisServiceClient('agentTrace')).resolves.toBeNull();

    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockCreateRedisWithPrefix.mockRejectedValueOnce(new Error('connect timeout'));
    await expect(getPatientRedisServiceClient('agentTrace')).resolves.toBeNull();

    const patient = { eval: vi.fn() };
    mockCreateRedisWithPrefix.mockResolvedValueOnce(patient);
    await expect(getPatientRedisServiceClient('agentTrace')).resolves.toBe(patient);
  });
});
