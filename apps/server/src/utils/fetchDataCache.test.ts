import { describe, expect, it, vi } from 'vitest';

import { createCachedFetch } from './fetchDataCache';

const setup = () => {
  let clock = 0;
  let body = 'v1';
  let status = 200;
  const base = vi.fn(async () => new Response(body, { status }));
  const cachedFetch = createCachedFetch(base as unknown as typeof fetch, { now: () => clock });
  return {
    base,
    cachedFetch,
    fail: (code: number) => (status = code),
    reply: (text: string) => {
      body = text;
      status = 200;
    },
    tick: (ms: number) => (clock += ms),
  };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createCachedFetch', () => {
  it('serves a revalidating fetch from the cache until it is stale', async () => {
    const { base, cachedFetch, tick } = setup();

    expect(await (await cachedFetch('https://a.test/x', { next: { revalidate: 60 } })).text()).toBe(
      'v1',
    );
    tick(30_000);
    expect(await (await cachedFetch('https://a.test/x', { next: { revalidate: 60 } })).text()).toBe(
      'v1',
    );

    expect(base).toHaveBeenCalledOnce();
  });

  it('answers a stale entry once while it refreshes in the background', async () => {
    const { base, cachedFetch, reply, tick } = setup();
    await cachedFetch('https://a.test/x', { next: { revalidate: 60 } });
    reply('v2');
    tick(61_000);

    expect(await (await cachedFetch('https://a.test/x', { next: { revalidate: 60 } })).text()).toBe(
      'v1',
    );
    await flush();
    expect(await (await cachedFetch('https://a.test/x', { next: { revalidate: 60 } })).text()).toBe(
      'v2',
    );
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('keeps the last good entry when the upstream fails', async () => {
    const { cachedFetch, fail, tick } = setup();
    await cachedFetch('https://a.test/x', { next: { revalidate: 60 } });
    fail(503);
    tick(61_000);

    await cachedFetch('https://a.test/x', { next: { revalidate: 60 } });
    await flush();
    const response = await cachedFetch('https://a.test/x', { next: { revalidate: 60 } });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('v1');
  });

  it('does not cache a failed response', async () => {
    const { base, cachedFetch, fail } = setup();
    fail(500);

    expect((await cachedFetch('https://a.test/x', { next: { revalidate: 60 } })).status).toBe(500);
    expect((await cachedFetch('https://a.test/x', { next: { revalidate: 60 } })).status).toBe(500);
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('keys entries by URL and headers', async () => {
    const { base, cachedFetch } = setup();

    await cachedFetch('https://a.test/x', {
      headers: { authorization: 'a' },
      next: { revalidate: 60 },
    });
    await cachedFetch('https://a.test/x', {
      headers: { authorization: 'b' },
      next: { revalidate: 60 },
    });
    await cachedFetch('https://a.test/y', { next: { revalidate: 60 } });

    expect(base).toHaveBeenCalledTimes(3);
  });

  it('caches force-cache fetches without a revalidate period', async () => {
    const { base, cachedFetch, tick } = setup();
    await cachedFetch('https://a.test/x', { cache: 'force-cache' });
    tick(10 ** 9);
    await cachedFetch('https://a.test/x', { cache: 'force-cache' });

    expect(base).toHaveBeenCalledOnce();
  });

  it.each([
    ['no cache options', undefined],
    ['revalidate 0', { next: { revalidate: 0 } }],
    ['a POST', { method: 'POST', next: { revalidate: 60 } }],
  ])('passes %s straight through', async (_, init) => {
    const { base, cachedFetch } = setup();

    await cachedFetch('https://a.test/x', init as RequestInit);
    await cachedFetch('https://a.test/x', init as RequestInit);

    expect(base).toHaveBeenCalledTimes(2);
  });

  it('shares one upstream request between concurrent callers', async () => {
    const { base, cachedFetch } = setup();

    const [a, b] = await Promise.all([
      cachedFetch('https://a.test/x', { next: { revalidate: 60 } }),
      cachedFetch('https://a.test/x', { next: { revalidate: 60 } }),
    ]);

    expect([await a.text(), await b.text()]).toEqual(['v1', 'v1']);
    expect(base).toHaveBeenCalledOnce();
  });
});
