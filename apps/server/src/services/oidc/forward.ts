import { getUserAuth } from '@lobechat/utils/server';

import { requestedHost } from '@/libs/oidc-provider/http-adapter';
import type { OidcServiceTarget } from '@/libs/oidc-provider/service';
import type { RouteRequest } from '@/server/utils/routeRequest';

const CREDENTIAL_HEADER = 'x-lobe-oidc-credential';
const ENTRY_HEADER = 'x-lobe-oidc-entry';
const USER_HEADER = 'x-lobe-oidc-user';
const OWN_HEADER_PREFIX = 'x-lobe-oidc-';

const TIMEOUT_MS = 15_000;

/** Belong to one connection, or describe a body that `fetch` has already decoded. */
const CONNECTION_HEADERS = new Set([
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
]);

/** The cookies that the provider itself sets. The others are none of its business. */
const PROVIDER_COOKIE = /^_(?:session|interaction)(?:[._]|$)/;

const providerCookies = (header: string | null) =>
  (header ?? '')
    .split(';')
    .map((it) => it.trim())
    .filter((it) => PROVIDER_COOKIE.test(it.split('=', 1)[0]))
    .join('; ');

/** The endpoint without the id of an authorization or a client. */
const endpointOf = (pathname: string) =>
  pathname.replace(/(\/oidc\/(?:auth|device|reg))\/(?!auth$).+/i, '$1/…');

/** What failed, without the message: that of a query repeats its values. */
const reasonOf = (error: unknown) => {
  const { cause, name } = error as { cause?: { code?: string }; name?: string };
  return [name, cause?.code].filter(Boolean).join(' ');
};

/** Every request to the service goes through here, so that one of them speaks for all. */
const send = (
  { baseUrl, tls, token }: OidcServiceTarget,
  pathAndSearch: string,
  { headers, ...init }: RequestInit & { headers: Headers },
) => {
  const url = `${baseUrl.replace(/\/$/, '')}${pathAndSearch}`;
  if (tls) return tls.fetch(url, { ...init, headers, redirect: 'manual' });
  headers.set(CREDENTIAL_HEADER, token);
  return fetch(url, { ...init, headers, redirect: 'manual' });
};

/** The service does not know this server, or does not let it do this. */
const isRefused = (answer: Response) => !!answer.headers.get('x-lobe-oidc-refused');

/** Throws unless the service answers a request that this server passes on. */
export const probeOidcService = async (service: OidcServiceTarget) => {
  const answer = await send(service, '/oidc/jwks', {
    headers: new Headers(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await answer.arrayBuffer();
  if (!answer.ok) throw new Error(`it answered ${answer.status}`);
};

const forwardedHeaders = async (req: RouteRequest) => {
  const headers = new Headers();
  req.headers.forEach((value, name) => {
    if (!CONNECTION_HEADERS.has(name) && !name.startsWith(OWN_HEADER_PREFIX) && name !== 'cookie')
      headers.set(name, value);
  });
  headers.set('accept-encoding', 'identity');
  headers.set(
    ENTRY_HEADER,
    requestedHost({
      'host': req.headers.get('host') ?? new URL(req.url).host,
      'x-forwarded-host': req.headers.get('x-forwarded-host') ?? '',
    }),
  );

  const cookie = req.headers.get('cookie');
  // API clients send no cookies, and need no lookup of who is signed in.
  if (cookie) {
    const kept = providerCookies(cookie);
    if (kept) headers.set('cookie', kept);
    const { userId } = await getUserAuth();
    if (userId) headers.set(USER_HEADER, encodeURIComponent(userId));
  }
  return headers;
};

/**
 * Passes a protocol request on to the OIDC service and returns its answer as it is. A service that
 * does not answer is an outage a client should retry, never a reason to sign the user out, and
 * never a reason to let the built-in provider answer half of a flow.
 */
export const forwardToOidcService = async (
  req: RouteRequest,
  service: OidcServiceTarget,
): Promise<Response> => {
  const { pathname, search } = new URL(req.url);
  // This server also takes its routes with a slash at the end. The service has a line for each
  // address outside of `/oidc`, without one.
  const path = pathname.startsWith('/oidc/') ? pathname : pathname.replace(/\/$/, '');
  const unavailable = (reason: string) => {
    if (!req.signal.aborted)
      console.error(
        `[OIDC] Cannot pass on ${req.method} ${endpointOf(pathname)} to the OIDC service: ${reason}`,
      );
    return Response.json(
      {
        error: 'temporarily_unavailable',
        error_description: 'the service cannot answer right now, try again',
      },
      { headers: { 'cache-control': 'no-store', 'retry-after': '1' }, status: 503 },
    );
  };

  let answer: Response;
  try {
    answer = await send(service, `${path}${search}`, {
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer(),
      headers: await forwardedHeaders(req),
      method: req.method,
      // The service gives back what it has claimed for a browser that goes away.
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch (error) {
    return unavailable(reasonOf(error));
  }
  if (isRefused(answer))
    return unavailable(
      `it does not accept ${service.tls ? 'the certificate of this server' : 'OIDC_SERVICE_TOKEN'}`,
    );

  const headers = new Headers();
  answer.headers.forEach((value, name) => {
    if (!CONNECTION_HEADERS.has(name) && name !== 'set-cookie' && name !== 'date')
      headers.set(name, value);
  });
  for (const cookie of answer.headers.getSetCookie()) headers.append('set-cookie', cookie);
  return new Response(answer.status === 204 ? null : answer.body, {
    headers,
    status: answer.status,
  });
};
