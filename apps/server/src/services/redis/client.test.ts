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
  vi.restoreAllMocks();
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

  it('keeps the circuit closed after one failed command', async () => {
    // One command timing out — a slow round trip, or this process's event loop stalling past
    // the 1s timeout — must not switch the whole scope off.
    const provider = {
      get: vi.fn().mockRejectedValueOnce(new Error('Command timed out')).mockResolvedValue('v'),
    };
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockResolvedValue(provider);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { getRedisServiceClient } = await loadClient();

    const client = await getRedisServiceClient('agentSteer');
    await expect(client!.get('k')).rejects.toThrow('Command timed out');

    const next = await getRedisServiceClient('agentSteer');
    expect(next).not.toBeNull();
    await expect(next!.get('k')).resolves.toBe('v');
    expect(warn).not.toHaveBeenCalled();
  });

  it('opens the circuit on a run of failed commands and logs why, without key data', async () => {
    // Redis can go down after the provider is memoized; acquisition would keep
    // returning it, so the command failures themselves must trip the circuit.
    const provider = {
      eval: vi.fn().mockRejectedValue(new Error('Command timed out')),
    };
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockResolvedValue(provider);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { DEFAULT_REDIS_CIRCUIT_POLICY, getRedisServiceClient } = await loadClient();

    for (let i = 0; i < DEFAULT_REDIS_CIRCUIT_POLICY.failureThreshold; i++) {
      const client = await getRedisServiceClient('agentSteer');
      expect(client).not.toBeNull();
      await expect(
        client!.eval('secret script', 1, 'secret-key', 'secret-value'),
      ).rejects.toThrow();
    }

    await expect(getRedisServiceClient('agentSteer')).resolves.toBeNull();
    expect(mockTryInitializeRedisWithPrefix).toHaveBeenCalledTimes(
      DEFAULT_REDIS_CIRCUIT_POLICY.failureThreshold,
    );

    expect(warn).toHaveBeenCalledTimes(1);
    const line = warn.mock.calls[0][0] as string;
    expect(JSON.parse(line)).toEqual({
      command: 'eval',
      cooldownMs: DEFAULT_REDIS_CIRCUIT_POLICY.cooldownMs,
      durationMs: expect.any(Number),
      errorMessage: 'Command timed out',
      errorName: 'Error',
      event: 'redis.circuit_open',
      failures: DEFAULT_REDIS_CIRCUIT_POLICY.failureThreshold,
      opens: 1,
      reopen: false,
      scope: 'agentSteer',
    });
    expect(line).not.toContain('secret');
  });

  it('starts the run of failures over after a command succeeds', async () => {
    const timeout = () => Promise.reject(new Error('Command timed out'));
    const provider = { get: vi.fn() };
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockResolvedValue(provider);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { DEFAULT_REDIS_CIRCUIT_POLICY, getRedisServiceClient } = await loadClient();
    const almost = DEFAULT_REDIS_CIRCUIT_POLICY.failureThreshold - 1;

    for (const outcome of ['fail', 'ok', 'fail'] as const) {
      for (let i = 0; i < (outcome === 'ok' ? 1 : almost); i++) {
        provider.get.mockImplementationOnce(outcome === 'ok' ? async () => 'v' : timeout);
        const client = await getRedisServiceClient('agentSteer');
        await client!.get('k').catch(() => {});
      }
    }

    await expect(getRedisServiceClient('agentSteer')).resolves.not.toBeNull();
  });

  it('forgets failures older than the window', async () => {
    vi.useFakeTimers();
    try {
      const provider = { get: vi.fn().mockRejectedValue(new Error('Command timed out')) };
      mockGetRedisConfig.mockReturnValue(enabledConfig);
      mockTryInitializeRedisWithPrefix.mockResolvedValue(provider);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { DEFAULT_REDIS_CIRCUIT_POLICY, getRedisServiceClient } = await loadClient();

      for (let i = 0; i < DEFAULT_REDIS_CIRCUIT_POLICY.failureThreshold; i++) {
        const client = await getRedisServiceClient('agentSteer');
        await client!.get('k').catch(() => {});
        // Spread wider than the window: never more than one or two inside it.
        vi.advanceTimersByTime(DEFAULT_REDIS_CIRCUIT_POLICY.failureWindowMs / 2);
      }

      await expect(getRedisServiceClient('agentSteer')).resolves.not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('half-opens after the cooldown: a success closes it, a failure reopens it for longer', async () => {
    vi.useFakeTimers();
    try {
      const provider = { get: vi.fn().mockRejectedValue(new Error('Command timed out')) };
      mockGetRedisConfig.mockReturnValue(enabledConfig);
      mockTryInitializeRedisWithPrefix.mockResolvedValue(provider);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const { DEFAULT_REDIS_CIRCUIT_POLICY: policy, getRedisServiceClient } = await loadClient();
      const fail = async () => {
        const client = await getRedisServiceClient('agentSteer');
        await client!.get('k').catch(() => {});
      };

      for (let i = 0; i < policy.failureThreshold; i++) await fail();
      await expect(getRedisServiceClient('agentSteer')).resolves.toBeNull();

      // Past the first cooldown, one caller probes; Redis is still out.
      vi.advanceTimersByTime(policy.cooldownMs);
      await fail();
      expect(JSON.parse(warn.mock.calls[1][0] as string)).toMatchObject({
        cooldownMs: policy.cooldownMs * 2,
        failures: 1,
        opens: 2,
        reopen: true,
      });
      vi.advanceTimersByTime(policy.cooldownMs);
      await expect(getRedisServiceClient('agentSteer')).resolves.toBeNull();

      // Back: the next probe succeeds and closes it.
      vi.advanceTimersByTime(policy.cooldownMs);
      provider.get.mockResolvedValue('v');
      const probe = await getRedisServiceClient('agentSteer');
      await expect(probe!.get('k')).resolves.toBe('v');
      expect(JSON.parse(info.mock.calls[0][0] as string)).toMatchObject({
        event: 'redis.circuit_closed',
        openMs: policy.cooldownMs * 3,
        scope: 'agentSteer',
      });

      // Closed again with the first cooldown: one failure no longer reopens it.
      provider.get.mockRejectedValueOnce(new Error('Command timed out'));
      await fail();
      await expect(getRedisServiceClient('agentSteer')).resolves.not.toBeNull();
      provider.get.mockRejectedValue(new Error('Command timed out'));
      for (let i = 1; i < policy.failureThreshold; i++) await fail();
      expect(JSON.parse(warn.mock.calls[2][0] as string)).toMatchObject({
        cooldownMs: policy.cooldownMs,
        opens: 3,
        reopen: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('caps the cooldown of an outage that outlasts every probe', async () => {
    vi.useFakeTimers();
    try {
      const provider = { get: vi.fn().mockRejectedValue(new Error('Command timed out')) };
      mockGetRedisConfig.mockReturnValue(enabledConfig);
      mockTryInitializeRedisWithPrefix.mockResolvedValue(provider);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { DEFAULT_REDIS_CIRCUIT_POLICY: policy, getRedisServiceClient } = await loadClient();
      const fail = async () => {
        const client = await getRedisServiceClient('agentSteer');
        await client!.get('k').catch(() => {});
      };

      for (let i = 0; i < policy.failureThreshold; i++) await fail();
      for (let probe = 0; probe < 5; probe++) {
        vi.advanceTimersByTime(policy.maxCooldownMs);
        await fail();
      }

      const cooldowns = warn.mock.calls.map(([line]) => JSON.parse(line as string).cooldownMs);
      expect(cooldowns).toEqual([5000, 10_000, 20_000, 30_000, 30_000, 30_000]);
    } finally {
      vi.useRealTimers();
    }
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

describe('getRedisServiceReadClient', () => {
  it('reads on the patient connection while the circuit is closed, and degrades while it is open', async () => {
    const patient = { eval: vi.fn() };
    const shared = { eval: vi.fn().mockRejectedValue(new Error('Command timed out')) };
    mockGetRedisConfig.mockReturnValue(enabledConfig);
    mockTryInitializeRedisWithPrefix.mockResolvedValue(shared);
    mockCreateRedisWithPrefix.mockResolvedValue(patient);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { DEFAULT_REDIS_CIRCUIT_POLICY, getRedisServiceClient, getRedisServiceReadClient } =
      await loadClient();

    await expect(getRedisServiceReadClient('agentSteer')).resolves.toBe(patient);
    expect(mockCreateRedisWithPrefix).toHaveBeenCalledWith(
      expect.objectContaining({ commandTimeoutMs: 4000 }),
      'lobe:agentSteer',
    );

    for (let i = 0; i < DEFAULT_REDIS_CIRCUIT_POLICY.failureThreshold; i++) {
      const client = await getRedisServiceClient('agentSteer');
      await client!.eval('return 1', 0).catch(() => {});
    }
    await expect(getRedisServiceReadClient('agentSteer')).resolves.toBeNull();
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
