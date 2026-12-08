import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EdgeConfig } from './index';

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

const REDIS_URL = 'rediss://default:secret@edge-config.internal:6379';
const VERCEL_URL = 'https://edge-config.vercel.com/ecfg_x?token=y';

beforeEach(() => {
  env.INTERNAL_REDIS_URL = undefined;
  env.VERCEL_EDGE_CONFIG = undefined;
  vercel.get.mockReset();
  vercel.getAll.mockReset();
  vercel.createClient.mockReset().mockReturnValue({ get: vercel.get, getAll: vercel.getAll });
});

describe('EdgeConfig without INTERNAL_REDIS_URL', () => {
  it('is disabled when neither store is configured', () => {
    expect(EdgeConfig.isEnabled()).toBe(false);
    expect(() => new EdgeConfig().client).toThrow('VERCEL_EDGE_CONFIG is not set');
  });

  it('treats a blank INTERNAL_REDIS_URL as unset', async () => {
    env.INTERNAL_REDIS_URL = '';
    env.VERCEL_EDGE_CONFIG = VERCEL_URL;
    vercel.get.mockResolvedValue(['a']);
    const readRedis = vi.fn();

    expect(await new EdgeConfig({ readRedis }).getValue('assistant_whitelist')).toEqual(['a']);
    expect(readRedis).not.toHaveBeenCalled();
  });

  it('reads Vercel Edge Config, with or without a Redis reader', async () => {
    env.VERCEL_EDGE_CONFIG = VERCEL_URL;
    vercel.get.mockResolvedValue({ id: 1 });
    vercel.getAll.mockResolvedValue({ assistant_whitelist: ['a'] });
    const readRedis = vi.fn();

    expect(EdgeConfig.isEnabled()).toBe(true);
    expect(await new EdgeConfig().getValue('billboards')).toEqual({ id: 1 });
    expect(await new EdgeConfig({ readRedis }).getAgentRestrictions()).toEqual({
      blacklist: undefined,
      whitelist: ['a'],
    });

    expect(vercel.createClient).toHaveBeenCalledWith(VERCEL_URL);
    expect(vercel.get).toHaveBeenCalledWith('billboards');
    expect(vercel.getAll).toHaveBeenCalledWith(['assistant_blacklist', 'assistant_whitelist']);
    expect(readRedis).not.toHaveBeenCalled();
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

  it('reads every item through the Redis reader in one call and never reads Vercel', async () => {
    env.VERCEL_EDGE_CONFIG = VERCEL_URL;
    const readRedis = vi.fn(async (keys: readonly string[]) =>
      keys.includes('billboards') ? { billboards: { id: 7 } } : { assistant_whitelist: ['good'] },
    );
    const edgeConfig = new EdgeConfig({ readRedis });

    expect(await edgeConfig.getAgentRestrictions()).toEqual({
      blacklist: undefined,
      whitelist: ['good'],
    });
    expect(readRedis).toHaveBeenLastCalledWith(['assistant_blacklist', 'assistant_whitelist']);
    expect(await edgeConfig.getBillboards()).toEqual({ id: 7 });
    expect(readRedis).toHaveBeenLastCalledWith(['billboards']);
    expect(await edgeConfig.getValue('assistant_blacklist')).toBeUndefined();
    expect(vercel.createClient).not.toHaveBeenCalled();
  });

  it('throws the reader errors to the caller', async () => {
    const readRedis = vi.fn().mockRejectedValue(new Error('Edge Config Redis read failed'));

    await expect(new EdgeConfig({ readRedis }).getValue('billboards')).rejects.toThrow(
      'Edge Config Redis read failed',
    );
  });

  it('throws rather than reading Vercel when it was built without a Redis reader', async () => {
    env.VERCEL_EDGE_CONFIG = VERCEL_URL;

    await expect(new EdgeConfig().getAgentRestrictions()).rejects.toThrow(
      'INTERNAL_REDIS_URL is set but this EdgeConfig has no Redis reader',
    );
    expect(vercel.createClient).not.toHaveBeenCalled();
  });
});
