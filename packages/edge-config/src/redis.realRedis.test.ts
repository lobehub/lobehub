import IORedis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { EdgeConfig } from './index';
import { closeInternalRedisClient } from './internalRedis';
import { resetEdgeConfigRedisState } from './redis';

/**
 * Reads Edge Config from a real Redis. Skipped unless `EDGE_CONFIG_REAL_REDIS_URL`
 * points at a disposable instance (its `edge-config:*` keys are overwritten):
 *
 *   docker run -d --rm -p 127.0.0.1:6392:6379 valkey/valkey:8-alpine --requirepass pw
 *   EDGE_CONFIG_REAL_REDIS_URL=redis://:pw@127.0.0.1:6392 bunx vitest run src/redis.realRedis.test.ts
 */
const url = process.env.EDGE_CONFIG_REAL_REDIS_URL;

const env = vi.hoisted(() => ({
  INTERNAL_REDIS_URL: undefined as string | undefined,
  VERCEL_EDGE_CONFIG: undefined as string | undefined,
}));

vi.mock('@/envs/app', () => ({ appEnv: env }));
vi.mock('@/envs/redis', () => ({ redisEnv: env }));

const timed = async <T>(work: Promise<T>) => {
  const startedAt = performance.now();
  const value = await work;
  return { ms: performance.now() - startedAt, value };
};

describe.skipIf(!url)('EdgeConfig on a real Redis', () => {
  let raw: IORedis;

  beforeAll(() => {
    raw = new IORedis(url!);
  });

  afterAll(async () => {
    const keys = await raw.keys('edge-config:*');
    if (keys.length > 0) await raw.del(...keys);
    raw.disconnect();
  });

  beforeEach(async () => {
    env.INTERNAL_REDIS_URL = url;
    env.VERCEL_EDGE_CONFIG = 'https://edge-config.vercel.com/unused';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const keys = await raw.keys('edge-config:*');
    if (keys.length > 0) await raw.del(...keys);
  });

  afterEach(async () => {
    await closeInternalRedisClient();
    resetEdgeConfigRedisState();
    vi.restoreAllMocks();
  });

  it('reads the JSON values written under edge-config:<item>', async () => {
    const billboard = { id: 1, items: [], slug: 's', title: 'T' };
    await raw.set('edge-config:billboards', JSON.stringify(billboard));
    await raw.set('edge-config:assistant_whitelist', JSON.stringify(['a', 'b']));

    const edgeConfig = new EdgeConfig();
    expect(await edgeConfig.getBillboards()).toEqual(billboard);
    expect(await edgeConfig.getAgentRestrictions()).toEqual({
      blacklist: undefined,
      whitelist: ['a', 'b'],
    });
  });

  it('treats missing keys and invalid JSON as unset items', async () => {
    await raw.set('edge-config:assistant_blacklist', '{oops');
    await raw.set('edge-config:assistant_whitelist', JSON.stringify(['ok']));

    const edgeConfig = new EdgeConfig();
    expect(await edgeConfig.getValue('feature_flags')).toBeUndefined();
    expect(await edgeConfig.getAgentRestrictions()).toEqual({
      blacklist: undefined,
      whitelist: ['ok'],
    });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('not valid JSON'));
  });

  it('degrades to unset items within the timeout on a wrong password', async () => {
    const wrong = new URL(url!);
    wrong.username = 'default';
    wrong.password = 'definitely-wrong';
    env.INTERNAL_REDIS_URL = wrong.toString();

    const { ms, value } = await timed(new EdgeConfig().getValue('billboards'));
    expect(value).toBeUndefined();
    expect(ms).toBeLessThan(2500);
    expect(console.warn).toHaveBeenCalled();
  });

  it('degrades at once when nothing listens on the port', async () => {
    env.INTERNAL_REDIS_URL = 'redis://127.0.0.1:1';

    const { ms, value } = await timed(new EdgeConfig().getAgentRestrictions());
    expect(value).toEqual({ blacklist: undefined, whitelist: undefined });
    expect(ms).toBeLessThan(2500);
  });

  it('degrades within the connect timeout when the host never answers', async () => {
    // A non-routable address: the TCP handshake is never answered.
    env.INTERNAL_REDIS_URL = 'redis://10.255.255.1:6379';

    const { ms, value } = await timed(new EdgeConfig().getValue('billboards'));
    expect(value).toBeUndefined();
    expect(ms).toBeLessThan(2500);
  });
});
