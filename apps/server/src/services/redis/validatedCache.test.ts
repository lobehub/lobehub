import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  runConditionalGetScript,
  scriptRejection,
} from '@/server/modules/Redis/conditionalGet.fake';

import { createValidatedCache, StringLru } from './validatedCache';

const createClient = (entries: Record<string, string> = {}) => {
  const values = new Map(Object.entries(entries));
  const expire = vi.fn(async () => 1);
  return {
    expire,
    values,
    eval: vi.fn(async (_script: string, numkeys: number, ...args: (string | number)[]) =>
      runConditionalGetScript(values, numkeys, args, expire),
    ),
    mget: vi.fn(async (...keys: string[]) => keys.map((key) => values.get(key) ?? null)),
    pipeline: () => {
      const pipe = { exec: async () => [], expire: () => pipe };
      return pipe;
    },
  };
};

/** Keys whose value Redis sent back, i.e. downloads rather than confirmations. */
const downloads = async (client: ReturnType<typeof createClient>, index: number) => {
  const result = (await client.eval.mock.results[index].value) as (number | string)[];
  const [, numkeys, ...args] = client.eval.mock.calls[index];
  return args.slice(0, numkeys as number).filter((_, i) => typeof result[i] === 'string');
};

afterEach(() => {
  vi.useRealTimers();
});

describe('StringLru', () => {
  it('evicts the least recently used entries past the character bound', () => {
    const lru = new StringLru<{ value: string }>(6);
    lru.set('a', { value: 'aaa' });
    lru.set('b', { value: 'bbb' });
    lru.get('a');
    lru.set('c', { value: 'ccc' });

    expect(lru.get('a')).toBeDefined();
    expect(lru.get('b')).toBeUndefined();
    expect(lru.get('c')).toBeDefined();
  });

  it('keeps a single entry larger than the bound', () => {
    const lru = new StringLru<{ value: string }>(2);
    lru.set('big', { value: 'xxxx' });

    expect(lru.get('big')).toEqual({ value: 'xxxx' });
  });
});

describe('createValidatedCache', () => {
  it('downloads a value once and confirms it by hash afterwards', async () => {
    vi.useFakeTimers();
    const client = createClient({ k: 'value' });
    const cache = createValidatedCache({ maxChars: 1000, revalidateAfterMs: 0 });

    expect(await cache.read(client, ['k'])).toEqual(new Map([['k', 'value']]));
    vi.advanceTimersByTime(1);
    expect(await cache.read(client, ['k'])).toEqual(new Map([['k', 'value']]));

    expect(await downloads(client, 0)).toEqual(['k']);
    expect(await downloads(client, 1)).toEqual([]);
  });

  it('serves a recently confirmed copy without contacting Redis', async () => {
    vi.useFakeTimers();
    const client = createClient({ k: 'value' });
    const cache = createValidatedCache({ maxChars: 1000, revalidateAfterMs: 60_000 });

    await cache.read(client, ['k']);
    vi.advanceTimersByTime(59_999);
    await cache.read(client, ['k']);
    expect(client.eval).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await cache.read(client, ['k']);
    expect(client.eval).toHaveBeenCalledTimes(2);
  });

  it('downloads a value another writer replaced and drops a deleted one', async () => {
    const client = createClient({ gone: 'x', k: 'old' });
    const cache = createValidatedCache({ maxChars: 1000, revalidateAfterMs: 0 });
    await cache.read(client, ['k', 'gone']);

    client.values.set('k', 'new');
    client.values.delete('gone');

    expect(await cache.read(client, ['k', 'gone'])).toEqual(new Map([['k', 'new']]));
    expect(cache.peek('gone', Infinity)).toBeUndefined();
  });

  it('renews every key it finds when configured to', async () => {
    const client = createClient({ k: 'value' });
    const cache = createValidatedCache({
      maxChars: 1000,
      renewTtlSeconds: 3600,
      revalidateAfterMs: 0,
    });

    await cache.read(client, ['k', 'missing']);

    expect(client.expire.mock.calls).toEqual([['k', 3600]]);
  });

  it('confirms a remembered write without downloading it', async () => {
    const client = createClient({ k: 'mine' });
    const cache = createValidatedCache({ maxChars: 1000, revalidateAfterMs: 0 });
    cache.remember('k', 'mine');

    expect(await cache.read(client, ['k'])).toEqual(new Map([['k', 'mine']]));
    expect(await downloads(client, 0)).toEqual([]);
  });

  it('serves a degraded read without caching it', async () => {
    const client = createClient({ k: 'value' });
    client.eval.mockRejectedValueOnce(scriptRejection());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = createValidatedCache({ maxChars: 1000, revalidateAfterMs: 60_000 });

    expect(await cache.read(client, ['k'])).toEqual(new Map([['k', 'value']]));
    expect(cache.peek('k', Infinity)).toBeUndefined();
    warn.mockRestore();
  });

  it('peeks only at copies confirmed within the given age', () => {
    vi.useFakeTimers();
    const cache = createValidatedCache({ maxChars: 1000, revalidateAfterMs: 0 });
    cache.remember('k', 'value');
    vi.advanceTimersByTime(1000);

    expect(cache.peek('k', 1001)).toBe('value');
    expect(cache.peek('k', 1000)).toBeUndefined();
  });

  it('uses the copy it asked about even if it was evicted during the round trip', async () => {
    const client = createClient({ a: 'aaaa', b: 'bbbb' });
    const cache = createValidatedCache({ maxChars: 4, revalidateAfterMs: 0 });
    cache.remember('a', 'aaaa');
    const pending = cache.read(client, ['a']);
    cache.remember('b', 'bbbb');

    expect(await pending).toEqual(new Map([['a', 'aaaa']]));
  });

  it('keeps a value remembered while an older read was in flight', async () => {
    const client = createClient({ k: 'v1' });
    const cache = createValidatedCache({ maxChars: 1000, revalidateAfterMs: 0 });
    const pending = cache.read(client, ['k']);
    client.values.set('k', 'v2');
    cache.remember('k', 'v2');

    expect(await pending).toEqual(new Map([['k', 'v1']]));
    expect(cache.peek('k', Infinity)).toBe('v2');
  });

  it('keeps a copy forgotten while an older read was in flight forgotten', async () => {
    const client = createClient({ k: 'value' });
    const cache = createValidatedCache({ maxChars: 1000, revalidateAfterMs: 0 });
    const pending = cache.read(client, ['k']);
    cache.forget('k');
    await pending;

    expect(cache.peek('k', Infinity)).toBeUndefined();
  });

  it('stops serving a forgotten copy', async () => {
    const client = createClient({ k: 'value' });
    const cache = createValidatedCache({ maxChars: 1000, revalidateAfterMs: 60_000 });
    cache.remember('k', 'stale');
    cache.forget('k');

    expect(await cache.read(client, ['k'])).toEqual(new Map([['k', 'value']]));
  });
});
