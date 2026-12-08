// @vitest-environment node
import IORedis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getManyIfChanged, hashRedisValue } from './conditionalGet';

/**
 * Runs the conditional-read script against a real Redis, including `redis.sha1hex` and the
 * client key prefix. Skipped unless `CONDITIONAL_GET_REAL_REDIS_URL` points at a disposable
 * instance:
 *
 *   docker run -d -p 127.0.0.1:6391:6379 redis:7-alpine
 *   CONDITIONAL_GET_REAL_REDIS_URL=redis://127.0.0.1:6391 vitest run apps/server/src/modules/Redis/conditionalGet.realRedis.test.ts
 */
const url = process.env.CONDITIONAL_GET_REAL_REDIS_URL;

describe.skipIf(!url)('getManyIfChanged (real Redis)', () => {
  const prefix = `conditional-get-test-${Date.now()}`;
  let redis: IORedis;
  let raw: IORedis;

  beforeAll(() => {
    redis = new IORedis(url!, { keyPrefix: `${prefix}:` });
    raw = new IORedis(url!);
  });

  afterAll(async () => {
    const keys = await raw.keys(`${prefix}:*`);
    if (keys.length) await raw.del(...keys);
    redis.disconnect();
    raw.disconnect();
  });

  it('matches the server-side hash for multi-byte values and renews the keys', async () => {
    const same = JSON.stringify({ text: '上下文快照 🙂'.repeat(1000) });
    await redis.set('same', same, 'EX', 10);
    await redis.set('changed', 'new', 'EX', 10);

    const response = await getManyIfChanged(
      redis,
      [
        { key: 'same', knownHash: hashRedisValue(same) },
        { key: 'changed', knownHash: hashRedisValue('old') },
        { key: 'missing', knownHash: hashRedisValue('x') },
        { key: 'fresh-download' },
      ],
      { expireSeconds: 600 },
    );

    expect(response).toEqual({
      degraded: false,
      results: [
        { hash: hashRedisValue(same), status: 'unchanged' },
        { hash: hashRedisValue('new'), status: 'changed', value: 'new' },
        { status: 'missing' },
        { status: 'missing' },
      ],
    });
    expect(await raw.ttl(`${prefix}:same`)).toBeGreaterThan(10);
    expect(await raw.ttl(`${prefix}:changed`)).toBeGreaterThan(10);
  });

  it('leaves the TTL alone without expireSeconds', async () => {
    await redis.set('kept', 'v', 'EX', 10);

    await getManyIfChanged(redis, [{ key: 'kept', knownHash: hashRedisValue('v') }]);

    expect(await raw.ttl(`${prefix}:kept`)).toBeLessThanOrEqual(10);
  });
});
