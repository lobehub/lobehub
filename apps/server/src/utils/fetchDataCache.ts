interface NextFetchOptions {
  revalidate?: false | number;
  tags?: string[];
}

declare global {
  interface RequestInit {
    next?: NextFetchOptions;
  }
}

interface CachedResponse {
  body: ArrayBuffer;
  headers: [string, string][];
  status: number;
  statusText: string;
  storedAt: number;
}

export interface FetchDataCacheOptions {
  maxEntries?: number;
  now?: () => number;
}

const cacheLifetimeMs = (init?: RequestInit) => {
  const revalidate = init?.next?.revalidate;
  if (typeof revalidate === 'number') return revalidate > 0 ? revalidate * 1000 : undefined;
  if (revalidate === false || init?.cache === 'force-cache') return Number.POSITIVE_INFINITY;
};

const isCacheable = (input: RequestInfo | URL, init?: RequestInit) => {
  if (input instanceof Request) return false;
  const method = (init?.method ?? 'GET').toUpperCase();
  return method === 'GET' && init?.body == null && init?.cache !== 'no-store';
};

const keyOf = (input: string | URL, init?: RequestInit) =>
  JSON.stringify([String(input), [...new Headers(init?.headers)].sort()]);

const toResponse = (entry: CachedResponse) =>
  new Response(entry.body.slice(0), {
    headers: entry.headers,
    status: entry.status,
    statusText: entry.statusText,
  });

// Next.js kept a data cache for fetches that asked for one (`next.revalidate`, `force-cache`):
// an entry is served until it is stale, then once more while it is refreshed in the background,
// and kept when the refresh fails, so a throttled upstream does not take its pages down with it.
export const createCachedFetch = (
  baseFetch: typeof fetch,
  { maxEntries = 500, now = Date.now }: FetchDataCacheOptions = {},
): typeof fetch => {
  const entries = new Map<string, CachedResponse>();

  const store = (key: string, entry: CachedResponse) => {
    entries.delete(key);
    entries.set(key, entry);
    if (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
  };

  type Outcome = { entry: CachedResponse } | { response: Response };
  const refreshing = new Map<string, Promise<Outcome>>();

  const load = (key: string, input: string | URL, init?: RequestInit) => {
    const running = refreshing.get(key);
    if (running) return running;

    const loading = (async (): Promise<Outcome> => {
      const response = await baseFetch(input, init);
      if (!response.ok) return { response };
      const entry: CachedResponse = {
        body: await response.arrayBuffer(),
        headers: [...response.headers],
        status: response.status,
        statusText: response.statusText,
        storedAt: now(),
      };
      store(key, entry);
      return { entry };
    })().finally(() => refreshing.delete(key));

    refreshing.set(key, loading);
    return loading;
  };

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const lifetimeMs = cacheLifetimeMs(init);
    if (lifetimeMs === undefined || !isCacheable(input, init)) return baseFetch(input, init);

    const url = input as string | URL;
    const key = keyOf(url, init);
    const cached = entries.get(key);

    if (cached) {
      if (now() - cached.storedAt >= lifetimeMs) void load(key, url, init).catch(() => {});
      return toResponse(cached);
    }

    const outcome = await load(key, url, init);
    return 'entry' in outcome ? toResponse(outcome.entry) : outcome.response.clone();
  }) as typeof fetch;
};

export const installFetchDataCache = (options?: FetchDataCacheOptions) => {
  globalThis.fetch = createCachedFetch(globalThis.fetch.bind(globalThis), options);
};
