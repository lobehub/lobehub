import type { Handler } from 'hono';

import { goApiEnv } from '@/envs/goApi';

/** Longer than the service takes at most, so that its own answer arrives. */
const TIMEOUT_MS = 70_000;

/** Belong to one connection, or describe a body that `fetch` has already decoded. */
const CONNECTION_HEADERS = [
  'connection',
  'content-encoding',
  'content-length',
  'expect',
  'host',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

const withoutConnection = (source: Headers) => {
  const headers = new Headers(source);
  for (const name of CONNECTION_HEADERS) headers.delete(name);
  return headers;
};

/** In the form of Connect, which its clients read. */
const refuse = (status: 404 | 503, code: string, message: string) =>
  Response.json({ code, message }, { headers: { 'cache-control': 'no-store' }, status });

/**
 * Passes a request below `/rpc` on to the API service in Go. A gateway in front of this server can
 * do the same without the detour; then nothing arrives here. The service checks by itself who sent
 * a request, and needs nothing from this server for that.
 */
export const forwardToGoApi: Handler = async (c) => {
  const baseUrl = goApiEnv.GO_API_URL;
  if (!baseUrl) return refuse(404, 'unimplemented', 'this server has no API service in Go');

  const request = c.req.raw;
  const { pathname, search } = new URL(request.url);
  const headers = withoutConnection(request.headers);
  headers.set('accept-encoding', 'identity');
  try {
    const answer = await fetch(`${baseUrl.replace(/\/$/, '')}${pathname}${search}`, {
      body: request.body,
      // @ts-expect-error: required for a body that is a stream, and missing in the types of the DOM
      duplex: 'half',
      headers,
      method: request.method,
      redirect: 'manual',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
    return new Response(answer.body, {
      headers: withoutConnection(answer.headers),
      status: answer.status,
    });
  } catch (error) {
    if (!request.signal.aborted)
      console.error(`[GoApi] Cannot pass on ${pathname}:`, (error as Error).cause ?? error);
    return refuse(503, 'unavailable', 'the service cannot answer right now, try again');
  }
};
