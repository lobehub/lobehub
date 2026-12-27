import { cliClientHeaders } from '../constants/clientIdentity';

type FetchInput = Parameters<typeof globalThis.fetch>[0];
type FetchInit = NonNullable<Parameters<typeof globalThis.fetch>[1]>;
type FetchHeaders = NonNullable<FetchInit['headers']>;

/**
 * Merge headers case-insensitively so `User-Agent` from the caller replaces the
 * default instead of sitting next to it as a second `user-agent` entry.
 */
const mergeHeaders = (headers: FetchHeaders | undefined): Record<string, string> => {
  const merged: Record<string, string> = {};

  const set = (key: string, value: string) => {
    const existing = Object.keys(merged).find((name) => name.toLowerCase() === key.toLowerCase());
    if (existing && existing !== key) delete merged[existing];
    merged[key] = value;
  };

  for (const [key, value] of Object.entries(cliClientHeaders)) set(key, value);

  if (!headers) return merged;

  if (headers instanceof Headers) {
    headers.forEach((value, key) => set(key, value));
    return merged;
  }

  if (Array.isArray(headers)) {
    for (const [key, value] of headers as [string, string][]) set(key, value);
    return merged;
  }

  for (const [key, value] of Object.entries(headers as Record<string, string>)) set(key, value);
  return merged;
};

/**
 * The one `fetch` every CLI request to LobeHub (server, gateway, auth) goes
 * through. Client identity headers (`User-Agent`, `x-lobe-client-version`) are
 * attached here, so callers never pass them and new endpoints get them for
 * free. Requests to third-party URLs (presigned uploads, npm registry, external
 * sticker APIs) keep using the global `fetch` and do not carry them.
 */
export const cliFetch = (input: FetchInput, init?: FetchInit): Promise<Response> => {
  const inputHeaders =
    typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined;
  return globalThis.fetch(input, {
    ...init,
    headers: mergeHeaders(init?.headers ?? inputHeaders),
  });
};
