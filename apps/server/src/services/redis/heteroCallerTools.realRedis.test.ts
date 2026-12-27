// @vitest-environment node
import IORedis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Runs the caller-tool scripts against a real Redis with a key prefix. Skipped
 * unless `HETERO_CALLER_TOOLS_REAL_REDIS_URL` points at a disposable instance:
 *
 *   docker run -d -p 127.0.0.1:6391:6379 redis:7-alpine
 *   HETERO_CALLER_TOOLS_REAL_REDIS_URL=redis://127.0.0.1:6391 vitest run apps/server/src/services/redis/heteroCallerTools.realRedis.test.ts
 */
const url = process.env.HETERO_CALLER_TOOLS_REAL_REDIS_URL;
const prefix = `hetero-caller-tools-test-${Date.now()}:`;
const clients = vi.hoisted(() => ({ redis: null as unknown }));

vi.mock('@/envs/redis', () => ({ getRedisConfig: () => ({ enabled: true }) }));
vi.mock('./client', () => ({ getPatientRedisServiceClient: async () => clients.redis }));

const { heteroCallerTools } = await import('./heteroCallerTools');

const call = (id: string, createdAt: number) => ({ arguments: '{}', createdAt, id, name: 'draw' });

describe.skipIf(!url)('heteroCallerTools (real Redis)', () => {
  let raw: IORedis;

  beforeAll(() => {
    clients.redis = new IORedis(url!, { keyPrefix: prefix });
    raw = new IORedis(url!);
  });

  afterAll(async () => {
    const keys = await raw.keys(`${prefix}*`);
    if (keys.length) await raw.del(...keys);
    (clients.redis as IORedis).disconnect();
    raw.disconnect();
  });

  it('settles, refuses a redelivered request, restores and expires under the prefix', async () => {
    await heteroCallerTools.add('op', call('a', 1));
    await heteroCallerTools.add('op', call('b', 2));

    expect(await heteroCallerTools.take('op', ['a', 'b', 'missing'])).toEqual(['a', 'b']);
    await heteroCallerTools.add('op', call('a', 1));
    expect(await heteroCallerTools.list('op')).toEqual([]);

    await heteroCallerTools.restore('op', [call('b', 2)]);
    expect(await heteroCallerTools.list('op')).toEqual([call('b', 2)]);
    expect(await heteroCallerTools.take('op', ['b'])).toEqual(['b']);

    const keys = await raw.keys(`${prefix}*`);
    expect(keys).toEqual([expect.stringContaining('settled')]);
    expect(await raw.ttl(keys[0])).toBeGreaterThan(60 * 60);
  });
});
