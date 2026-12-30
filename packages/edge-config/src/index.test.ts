import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EdgeConfig } from './index';

const env = vi.hoisted(() => ({
  INTERNAL_REDIS_URL: undefined as string | undefined,
}));

vi.mock('@/envs/redis', () => ({ redisEnv: env }));

const REDIS_URL = 'rediss://default:secret@edge-config.internal:6379';

beforeEach(() => {
  env.INTERNAL_REDIS_URL = undefined;
});

describe('EdgeConfig without INTERNAL_REDIS_URL', () => {
  it('is disabled', () => {
    expect(EdgeConfig.isEnabled()).toBe(false);
  });

  it('treats a blank INTERNAL_REDIS_URL as unset', () => {
    env.INTERNAL_REDIS_URL = '';

    expect(EdgeConfig.isEnabled()).toBe(false);
  });

  it('throws instead of reading', async () => {
    const readRedis = vi.fn();

    await expect(new EdgeConfig({ readRedis }).getValue('billboards')).rejects.toThrow(
      'INTERNAL_REDIS_URL is not set',
    );
    expect(readRedis).not.toHaveBeenCalled();
  });
});

describe('EdgeConfig with INTERNAL_REDIS_URL', () => {
  beforeEach(() => {
    env.INTERNAL_REDIS_URL = REDIS_URL;
  });

  it('is enabled', () => {
    expect(EdgeConfig.isEnabled()).toBe(true);
  });

  it('reads every item through the Redis reader in one call', async () => {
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
  });

  it('throws the reader errors to the caller', async () => {
    const readRedis = vi.fn().mockRejectedValue(new Error('Edge Config Redis read failed'));

    await expect(new EdgeConfig({ readRedis }).getValue('billboards')).rejects.toThrow(
      'Edge Config Redis read failed',
    );
  });

  it('throws when it was built without a Redis reader', async () => {
    await expect(new EdgeConfig().getAgentRestrictions()).rejects.toThrow(
      'INTERNAL_REDIS_URL is set but this EdgeConfig has no Redis reader',
    );
  });
});
