// @vitest-environment node
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import Redis from 'ioredis';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { HOST_AREAS, type HostStore, memoryStore, redisStore } from './agentRuntimeHost';

/**
 * Both stores have to behave the same. The Redis half is skipped unless
 * `AGENT_RUNTIME_HOST_REAL_REDIS_URL` points at a disposable database.
 */
const url = process.env.AGENT_RUNTIME_HOST_REAL_REDIS_URL;
const deployment = `test-${Date.now()}`;
const redis = url ? new Redis(url) : undefined;

afterAll(async () => {
  if (!redis) return;
  const keys = await redis.keys(`agent:*:${deployment}:*`);
  // One at a time: in cluster mode, no command takes keys of several slots.
  for (const key of keys) await redis.del(key);
  redis.disconnect();
});

const stores: [string, (() => HostStore) | undefined][] = [
  ['memory', memoryStore],
  ['Redis', redis && (() => redisStore(redis, deployment))],
];
describe('names in Redis', () => {
  it('uses other second parts than the Go services', async () => {
    const source = await readFile(
      path.resolve(import.meta.dirname, '../../../../../go/internal/redisdb/keys.go'),
      'utf8',
    );
    const go = [...source.matchAll(/"agent:([a-z-]+):/g)].map(([, area]) => area);
    expect(go).toContain('exec');
    expect(HOST_AREAS.filter((area) => go.includes(area))).toEqual([]);

    // The Go side checks its own names against this list.
    const [, listed] = /LobeHub = \[\]string\{(.+)\}/.exec(source)!;
    expect(JSON.parse(`[${listed}]`)).toEqual(HOST_AREAS);
  });

  it.skipIf(!redis)('starts every key and the channel with what it is for', async () => {
    const store = redisStore(redis!, deployment);
    const listener = vi.fn();
    await store.subscribe(listener);
    await store.publish('hello');
    await vi.waitFor(() => expect(listener).toHaveBeenCalledWith('hello'));
    await store.set('tool:call:a', 'a', 60_000);
    await store.enqueue('turn:deleted', ['a']);

    expect((await redis!.keys(`*${deployment}*`)).sort()).toEqual([
      `agent:tool:${deployment}:call:a`,
      `agent:turn:${deployment}:deleted`,
    ]);
    expect(await redis!.pubsub('CHANNELS', `*${deployment}*`)).toEqual([
      `agent:tool:${deployment}:events`,
    ]);
  });
});

describe.each(stores)('Agent Runtime host store in %s', (_name, open) => {
  it.skipIf(!open)('claims a key once until it expires or is deleted', async () => {
    const store = open!();
    expect(await store.setNew('tool:claim', 'a', 150)).toBe(true);
    expect(await store.setNew('tool:claim', 'b', 150)).toBe(false);
    expect(await store.get('tool:claim')).toBe('a');
    await vi.waitFor(async () => expect(await store.get('tool:claim')).toBeNull());
    expect(await store.setNew('tool:claim', 'b', 60_000)).toBe(true);
    await store.delete('tool:claim');
    expect(await store.get('tool:claim')).toBeNull();
    await store.set('tool:claim', 'c', 60_000);
    await store.set('tool:claim', 'd', 60_000);
    expect(await store.get('tool:claim')).toBe('d');
    await store.delete('tool:claim');
  });

  it.skipIf(!open)('gives work to one taker at a time until it is done', async () => {
    const store = open!();
    expect(await store.claim('tool:work', 10, 100)).toEqual([]);
    await store.enqueue('tool:work', []);
    await store.enqueue('tool:work', ['a', 'b', 'c']);
    await store.enqueue('tool:work', ['c']);
    const taken = await Promise.all([
      store.claim('tool:work', 2, 100),
      store.claim('tool:work', 2, 100),
    ]);
    expect(taken.map(({ length }) => length).sort()).toEqual([1, 2]);
    expect(taken.flat().sort()).toEqual(['a', 'b', 'c']);
    expect(await store.claim('tool:work', 10, 100)).toEqual([]);
    await store.done('tool:work', 'b');
    const again: string[] = [];
    await vi.waitFor(async () => {
      again.push(...(await store.claim('tool:work', 10, 60_000)));
      expect(again.sort()).toEqual(['a', 'c']);
    });
    await store.done('tool:work', 'a');
    await store.done('tool:work', 'c');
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
