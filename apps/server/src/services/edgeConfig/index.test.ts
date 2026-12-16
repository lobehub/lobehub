import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EdgeConfig } from './index';

const env = vi.hoisted(() => ({
  INTERNAL_REDIS_URL: undefined as string | undefined,
  VERCEL_EDGE_CONFIG: undefined as string | undefined,
}));

vi.mock('@/envs/app', () => ({ appEnv: env }));
vi.mock('@/envs/redis', () => ({ redisEnv: env }));

const read = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/redis', () => ({ redisService: { edgeConfig: { read } } }));

beforeEach(() => {
  env.INTERNAL_REDIS_URL = undefined;
  env.VERCEL_EDGE_CONFIG = undefined;
  read.mockReset();
});

describe('EdgeConfig (server)', () => {
  it('reads the internal Redis through the Redis service when INTERNAL_REDIS_URL is set', async () => {
    env.INTERNAL_REDIS_URL = 'redis://edge-config.internal:6379';
    env.VERCEL_EDGE_CONFIG = 'https://edge-config.vercel.com/ecfg_x?token=y';
    read.mockResolvedValue({ assistant_whitelist: ['a'] });

    expect(EdgeConfig.isEnabled()).toBe(true);
    expect(await new EdgeConfig().getAgentRestrictions()).toEqual({
      blacklist: undefined,
      whitelist: ['a'],
    });
    expect(read).toHaveBeenCalledWith(['assistant_blacklist', 'assistant_whitelist']);
  });

  it('is disabled when neither store is configured', () => {
    expect(EdgeConfig.isEnabled()).toBe(false);
  });
});
