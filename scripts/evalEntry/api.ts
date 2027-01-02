import superjson from 'superjson';

import type { EvalState } from './state';

/** A call to LobeHub's tRPC API. */
export const createApi =
  ({ apiKey, url }: Pick<EvalState, 'apiKey' | 'url'>) =>
  async <T = any>(type: 'mutation' | 'query', path: string, input: unknown): Promise<T> => {
    const body = JSON.stringify(superjson.serialize(input));
    const target = `${url}/trpc/lambda/${path}`;
    const headers = { 'Content-Type': 'application/json', 'X-API-Key': apiKey };
    const response =
      type === 'query'
        ? await fetch(`${target}?input=${encodeURIComponent(body)}`, { headers })
        : await fetch(target, { body, headers, method: 'POST' });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${path} answered ${response.status}: ${text.slice(0, 1000)}`);
    }
    return superjson.deserialize(JSON.parse(text).result.data);
  };

export type Api = ReturnType<typeof createApi>;
