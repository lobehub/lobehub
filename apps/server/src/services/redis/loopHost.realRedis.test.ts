// @vitest-environment node
import Redis from 'ioredis';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { type HostStore, memoryStore, redisStore } from './loopHost';

/**
 * Both stores have to behave the same. The Redis half is skipped unless
 * `LOOP_HOST_REAL_REDIS_URL` points at a disposable database.
 */
const url = process.env.LOOP_HOST_REAL_REDIS_URL;
const deployment = `test-${Date.now()}`;
const redis = url ? new Redis(url) : undefined;

afterAll(async () => {
  if (!redis) return;
  const keys = await redis.keys(`loop-host:${deployment}:*`);
  if (keys.length) await redis.del(...keys);
  redis.disconnect();
});

const stores: [string, (() => HostStore) | undefined][] = [
  ['memory', memoryStore],
  ['Redis', redis && (() => redisStore(redis, deployment))],
];
describe.skipIf(!redis)('names in Redis', () => {
  // The Go engine may share the instance, with an account that reaches `loop:*` alone.
  it('leaves the `loop:` prefix to the Go engine, for keys and for the channel', async () => {
    const store = redisStore(redis!, deployment);
    const listener = vi.fn();
    await store.subscribe(listener);
    await store.publish('hello');
    await vi.waitFor(() => expect(listener).toHaveBeenCalledWith('hello'));
    await store.set('named', 'a', 60_000);
    await store.enqueue('named-work', ['a']);

    const mine = `loop-host:${deployment}:`;
    expect((await redis!.keys(`*${deployment}*`)).sort()).toEqual([
      `${mine}named`,
      `${mine}named-work`,
    ]);
    expect(await redis!.pubsub('CHANNELS', `*${deployment}*`)).toEqual([`${mine}events`]);
  });
});

describe.each(stores)('loop host store in %s', (_name, open) => {
  it.skipIf(!open)('claims a key once until it expires or is deleted', async () => {
    const store = open!();
    expect(await store.setNew('claim', 'a', 150)).toBe(true);
    expect(await store.setNew('claim', 'b', 150)).toBe(false);
    expect(await store.get('claim')).toBe('a');
    await vi.waitFor(async () => expect(await store.get('claim')).toBeNull());
    expect(await store.setNew('claim', 'b', 60_000)).toBe(true);
    await store.delete('claim');
    expect(await store.get('claim')).toBeNull();
    await store.set('claim', 'c', 60_000);
    await store.set('claim', 'd', 60_000);
    expect(await store.get('claim')).toBe('d');
    await store.delete('claim');
  });

  it.skipIf(!open)('gives work to one taker at a time until it is done', async () => {
    const store = open!();
    expect(await store.claim('work', 10, 100)).toEqual([]);
    await store.enqueue('work', []);
    await store.enqueue('work', ['a', 'b', 'c']);
    await store.enqueue('work', ['c']);
    const taken = await Promise.all([store.claim('work', 2, 100), store.claim('work', 2, 100)]);
    expect(taken.map(({ length }) => length).sort()).toEqual([1, 2]);
    expect(taken.flat().sort()).toEqual(['a', 'b', 'c']);
    expect(await store.claim('work', 10, 100)).toEqual([]);
    await store.done('work', 'b');
    const again: string[] = [];
    await vi.waitFor(async () => {
      again.push(...(await store.claim('work', 10, 60_000)));
      expect(again.sort()).toEqual(['a', 'c']);
    });
    await store.done('work', 'a');
    await store.done('work', 'c');
  });

  it.skipIf(!open)('sends a message to every subscriber', async () => {
    const store = open!();
    const other = open === memoryStore ? store : open!();
    const got: string[] = [];
    await store.subscribe((message) => got.push(`1 ${message}`));
    await other.subscribe((message) => got.push(`2 ${message}`));
    await store.publish('stop');
    await vi.waitFor(() => expect(got.sort()).toEqual(['1 stop', '2 stop']));
  });
});
