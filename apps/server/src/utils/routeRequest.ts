import type { SerializeOptions } from 'cookie';
import { serialize } from 'cookie';

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const readCookies = (header: string | null) => {
  const entries = new Map<string, string>();
  for (const part of header?.split(';') ?? []) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    if (!name || entries.has(name)) continue;
    entries.set(name, decode(part.slice(separator + 1).trim()));
  }
  return entries;
};

export type RouteRequest = Request & {
  cookies: {
    get: (name: string) => { name: string; value: string } | undefined;
    getAll: () => { name: string; value: string }[];
    has: (name: string) => boolean;
  };
  nextUrl: URL;
};

export const toRouteRequest = (request: Request): RouteRequest => {
  if ('nextUrl' in request) return request as RouteRequest;
  const cookies = readCookies(request.headers.get('cookie'));

  return Object.defineProperties(request, {
    cookies: {
      value: {
        get: (name: string) => {
          const value = cookies.get(name);
          return value === undefined ? undefined : { name, value };
        },
        getAll: () => [...cookies].map(([name, value]) => ({ name, value })),
        has: (name: string) => cookies.has(name),
      },
    },
    nextUrl: { value: new URL(request.url) },
  }) as RouteRequest;
};

export const createRouteRequest = (input: RequestInfo | URL, init?: RequestInit) =>
  toRouteRequest(new Request(input, init));

export const appendSetCookie = (
  response: Response,
  name: string,
  value: string,
  options: SerializeOptions = {},
) => {
  response.headers.append('set-cookie', serialize(name, value, { path: '/', ...options }));
};
