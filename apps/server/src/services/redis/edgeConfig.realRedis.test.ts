// @vitest-environment node
import { EdgeConfig as EdgeConfigReader } from '@lobechat/edge-config';
import IORedis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeInternalRedisClient } from '@/server/modules/Redis/internal';

import { edgeConfig, resetEdgeConfigRedisState } from './edgeConfig';

/** The package's EdgeConfig reading through this domain, as `@/server/services/edgeConfig` builds it. */
class EdgeConfig extends EdgeConfigReader {
  constructor() {
    super({ readRedis: edgeConfig.read });
  }
}

/**
 * Reads Edge Config from a real Redis. Skipped unless `EDGE_CONFIG_REAL_REDIS_URL`
 * points at a disposable instance (its `edge-config:*` keys are overwritten):
 *
 *   docker run -d --rm -p 127.0.0.1:6392:6379 valkey/valkey:8-alpine --requirepass pw
 *   EDGE_CONFIG_REAL_REDIS_URL=redis://:pw@127.0.0.1:6392 bunx vitest run apps/server/src/services/redis/edgeConfig.realRedis.test.ts
 */
const url = process.env.EDGE_CONFIG_REAL_REDIS_URL;

const env = vi.hoisted(() => ({
  INTERNAL_REDIS_URL: undefined as string | undefined,
  VERCEL_EDGE_CONFIG: undefined as string | undefined,
}));

vi.mock('@/envs/app', () => ({ appEnv: env }));
vi.mock('@/envs/redis', () => ({ redisEnv: env }));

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

  // Failure paths assert the outcome only; the timeout settings that bound them are
  // covered deterministically in edgeConfig.test.ts.
  it('throws on a wrong password', async () => {
    const wrong = new URL(url!);
    wrong.username = 'default';
    wrong.password = 'definitely-wrong';
    env.INTERNAL_REDIS_URL = wrong.toString();

    await expect(new EdgeConfig().getValue('billboards')).rejects.toThrow(
      'Edge Config Redis read failed',
    );
    expect(console.warn).toHaveBeenCalled();
  });

  it('throws when nothing listens on the port', async () => {
    env.INTERNAL_REDIS_URL = 'redis://127.0.0.1:1';

    await expect(new EdgeConfig().getAgentRestrictions()).rejects.toThrow(
      'Edge Config Redis read failed',
    );
  });

  it('throws when the host never answers', async () => {
    // A non-routable address: the TCP handshake is never answered, so the connect timeout ends it.
    env.INTERNAL_REDIS_URL = 'redis://10.255.255.1:6379';

    await expect(new EdgeConfig().getValue('billboards')).rejects.toThrow(
      'Edge Config Redis read failed',
    );
  });
});
