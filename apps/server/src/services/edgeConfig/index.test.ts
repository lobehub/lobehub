import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EdgeConfig } from './index';

const env = vi.hoisted(() => ({
  CONFIG_REDIS_URL: undefined as string | undefined,
}));

vi.mock('@/envs/redis', () => ({ redisEnv: env }));

const read = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/redis', () => ({ redisService: { edgeConfig: { read } } }));

beforeEach(() => {
  env.CONFIG_REDIS_URL = undefined;
  read.mockReset();
});

describe('EdgeConfig (server)', () => {
  it('reads the internal Redis through the Redis service when CONFIG_REDIS_URL is set', async () => {
    env.CONFIG_REDIS_URL = 'redis://edge-config.internal:6379';
    read.mockResolvedValue({ assistant_whitelist: ['a'] });

    expect(EdgeConfig.isEnabled()).toBe(true);
    expect(await new EdgeConfig().getAgentRestrictions()).toEqual({
      blacklist: undefined,
      whitelist: ['a'],
    });
    expect(read).toHaveBeenCalledWith(['assistant_blacklist', 'assistant_whitelist']);
  });

  it('is disabled without CONFIG_REDIS_URL', () => {
    expect(EdgeConfig.isEnabled()).toBe(false);
  });
});
