import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EdgeConfig } from './index';
import { closeInternalRedisClient, getInternalRedisClient } from './internalRedis';
import { resetEdgeConfigRedisState } from './redis';

const env = vi.hoisted(() => ({
  INTERNAL_REDIS_URL: undefined as string | undefined,
  VERCEL_EDGE_CONFIG: undefined as string | undefined,
}));

vi.mock('@/envs/app', () => ({ appEnv: env }));
vi.mock('@/envs/redis', () => ({ redisEnv: env }));

const vercel = vi.hoisted(() => ({
  createClient: vi.fn(),
  get: vi.fn(),
  getAll: vi.fn(),
}));

vi.mock('@vercel/edge-config', () => ({
  createClient: vercel.createClient,
}));

const redis = vi.hoisted(() => ({
  constructed: [] as { options: Record<string, unknown>; url: string }[],
  get: vi.fn(),
  mget: vi.fn(),
  status: 'ready',
}));

vi.mock('ioredis', () => ({
  default: class FakeRedis {
    constructor(url: string, options: Record<string, unknown>) {
      redis.constructed.push({ options, url });
    }

    get status() {
      return redis.status;
    }

    disconnect() {}
    get(...args: unknown[]) {
      return redis.get(...args);
    }
    mget(...args: unknown[]) {
      return redis.mget(...args);
    }
    on() {
      return this;
    }
  },
}));

const REDIS_URL = 'rediss://default:secret@edge-config.internal:6379';
const VERCEL_URL = 'https://edge-config.vercel.com/ecfg_x?token=y';

beforeEach(() => {
  env.INTERNAL_REDIS_URL = undefined;
  env.VERCEL_EDGE_CONFIG = undefined;
  redis.constructed.length = 0;
  redis.status = 'ready';
  redis.get.mockReset();
  redis.mget.mockReset();
  vercel.get.mockReset();
  vercel.getAll.mockReset();
  vercel.createClient.mockReset().mockReturnValue({ get: vercel.get, getAll: vercel.getAll });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  await closeInternalRedisClient();
  resetEdgeConfigRedisState();
  vi.restoreAllMocks();
});

describe('EdgeConfig without INTERNAL_REDIS_URL', () => {
  it('is disabled when neither store is configured', async () => {
    expect(EdgeConfig.isEnabled()).toBe(false);
    expect(() => new EdgeConfig().client).toThrow('VERCEL_EDGE_CONFIG is not set');
    expect(await getInternalRedisClient()).toBeNull();
    expect(redis.constructed).toHaveLength(0);
  });

  it('treats a blank INTERNAL_REDIS_URL as unset', async () => {
    env.INTERNAL_REDIS_URL = '';
    env.VERCEL_EDGE_CONFIG = VERCEL_URL;
    vercel.get.mockResolvedValue(['a']);

    expect(await new EdgeConfig().getValue('assistant_whitelist')).toEqual(['a']);
    expect(redis.constructed).toHaveLength(0);
  });

  it('reads Vercel Edge Config and never opens Redis', async () => {
    env.VERCEL_EDGE_CONFIG = VERCEL_URL;
    vercel.get.mockResolvedValue({ id: 1 });
    vercel.getAll.mockResolvedValue({ assistant_whitelist: ['a'] });

    expect(EdgeConfig.isEnabled()).toBe(true);
    const edgeConfig = new EdgeConfig();
    expect(await edgeConfig.getValue('billboards')).toEqual({ id: 1 });
    expect(await edgeConfig.getAgentRestrictions()).toEqual({
      blacklist: undefined,
      whitelist: ['a'],
    });

    expect(vercel.createClient).toHaveBeenCalledWith(VERCEL_URL);
    expect(vercel.get).toHaveBeenCalledWith('billboards');
    expect(vercel.getAll).toHaveBeenCalledWith(['assistant_blacklist', 'assistant_whitelist']);
    expect(redis.constructed).toHaveLength(0);
  });

  it('still throws Vercel read errors to the caller', async () => {
    env.VERCEL_EDGE_CONFIG = VERCEL_URL;
    vercel.getAll.mockRejectedValue(new Error('vercel down'));

    await expect(new EdgeConfig().getAgentRestrictions()).rejects.toThrow('vercel down');
  });
});

describe('EdgeConfig with INTERNAL_REDIS_URL', () => {
  beforeEach(() => {
    env.INTERNAL_REDIS_URL = REDIS_URL;
  });

  it('is enabled with only the Redis store configured', () => {
    expect(EdgeConfig.isEnabled()).toBe(true);
  });

  it('prefers Redis over Vercel and reads all items with one MGET', async () => {
    env.VERCEL_EDGE_CONFIG = VERCEL_URL;
    redis.mget.mockResolvedValue([JSON.stringify(['bad']), JSON.stringify(['good'])]);

    const restrictions = await new EdgeConfig().getAgentRestrictions();

    expect(restrictions).toEqual({ blacklist: ['bad'], whitelist: ['good'] });
    expect(redis.mget).toHaveBeenCalledTimes(1);
    expect(redis.mget).toHaveBeenCalledWith(
      'edge-config:assistant_blacklist',
      'edge-config:assistant_whitelist',
    );
    expect(vercel.createClient).not.toHaveBeenCalled();
  });

  it('parses a single item, including a JSON null', async () => {
    redis.mget.mockResolvedValueOnce([JSON.stringify({ id: 7, items: [] })]);
    expect(await new EdgeConfig().getBillboards()).toEqual({ id: 7, items: [] });
    expect(redis.mget).toHaveBeenLastCalledWith('edge-config:billboards');

    redis.mget.mockResolvedValueOnce(['null']);
    expect(await new EdgeConfig().getValue('billboards')).toBeNull();
  });

  it('treats a missing key as an unset item', async () => {
    redis.mget.mockResolvedValueOnce([null]);
    expect(await new EdgeConfig().getValue('feature_flags')).toBeUndefined();

    redis.mget.mockResolvedValueOnce([null, JSON.stringify(['good'])]);
    const values = await new EdgeConfig().getValues(['assistant_blacklist', 'assistant_whitelist']);
    expect(values).toEqual({ assistant_whitelist: ['good'] });
    expect('assistant_blacklist' in values).toBe(false);
  });

  it('drops only the item whose value is not valid JSON, and logs it', async () => {
    redis.mget.mockResolvedValue(['{not json', JSON.stringify(['good'])]);

    expect(await new EdgeConfig().getAgentRestrictions()).toEqual({
      blacklist: undefined,
      whitelist: ['good'],
    });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('"assistant_blacklist" is not valid JSON'),
    );
  });

  it('throws to the caller when a command fails or times out, like Vercel, and logs it', async () => {
    redis.mget.mockRejectedValue(new Error('Command timed out'));

    // A failed read must not look like "no whitelist or blacklist": the caller decides.
    await expect(new EdgeConfig().getAgentRestrictions()).rejects.toThrow('Command timed out');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('Command timed out'));
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('secret'));
  });

  it('throws when the server rejects the credentials', async () => {
    redis.mget.mockRejectedValue(new Error('WRONGPASS invalid username-password pair'));

    await expect(new EdgeConfig().getValue('billboards')).rejects.toThrow('WRONGPASS');
  });

  it('throws without contacting the store for a few seconds after a failed read', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    redis.mget.mockRejectedValueOnce(new Error('Command timed out'));

    const edgeConfig = new EdgeConfig();
    await expect(edgeConfig.getValue('billboards')).rejects.toThrow('Command timed out');
    // A hung store would cost every request the command timeout; within the cooldown it costs none.
    now.mockReturnValue(1_004_000);
    await expect(edgeConfig.getValue('billboards')).rejects.toThrow(
      'skipped after a failed read: Command timed out',
    );
    expect(redis.mget).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_006_000);
    redis.mget.mockResolvedValueOnce([JSON.stringify({ id: 2 })]);
    expect(await edgeConfig.getValue('billboards')).toEqual({ id: 2 });
    expect(redis.mget).toHaveBeenCalledTimes(2);
  });

  it('fails at once while the connection is down instead of queueing the read', async () => {
    redis.status = 'reconnecting';

    await expect(new EdgeConfig().getValue('billboards')).rejects.toThrow(
      'connection is reconnecting',
    );
    expect(redis.mget).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('connection is reconnecting'),
    );
  });

  it('reads keys one by one when a cluster-mode store rejects a cross-slot MGET', async () => {
    redis.mget.mockRejectedValue(
      new Error("CROSSSLOT Keys in request don't hash to the same slot"),
    );
    redis.get.mockImplementation(async (key: string) =>
      key === 'edge-config:assistant_whitelist' ? JSON.stringify(['good']) : null,
    );

    expect(await new EdgeConfig().getAgentRestrictions()).toEqual({
      blacklist: undefined,
      whitelist: ['good'],
    });
    expect(redis.get).toHaveBeenCalledTimes(2);
  });

  it('opens one client per process with short timeouts and no per-command retries', async () => {
    redis.mget.mockResolvedValue([null]);

    await Promise.all([
      new EdgeConfig().getValue('billboards'),
      new EdgeConfig().getValue('feature_flags'),
    ]);
    await new EdgeConfig().getValue('billboards');

    expect(redis.constructed).toHaveLength(1);
    const [{ options, url }] = redis.constructed;
    expect(url).toBe(REDIS_URL);
    expect(options.connectTimeout).toBeLessThanOrEqual(2000);
    expect(options.commandTimeout).toBeLessThanOrEqual(2000);
    expect(options.maxRetriesPerRequest).toBe(0);
    expect((options.retryStrategy as (times: number) => number)(100)).toBeLessThanOrEqual(2000);
  });
});
