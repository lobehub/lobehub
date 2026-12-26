import { getUserAuth } from '@lobechat/utils/server';

import { requestedHost } from '@/libs/oidc-provider/http-adapter';
import type { RouteRequest } from '@/server/utils/routeRequest';

import { appsRefusedSince } from './appIssuer';

const APPS_BEFORE_HEADER = 'x-lobe-oidc-apps-before';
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

const forwardedHeaders = async (req: RouteRequest, token: string) => {
  const headers = new Headers();
  req.headers.forEach((value, name) => {
    if (!CONNECTION_HEADERS.has(name) && !name.startsWith(OWN_HEADER_PREFIX) && name !== 'cookie')
      headers.set(name, value);
  });
  headers.set('accept-encoding', 'identity');
  headers.set(CREDENTIAL_HEADER, token);
  headers.set(
    ENTRY_HEADER,
    requestedHost({
      'host': req.headers.get('host') ?? new URL(req.url).host,
      'x-forwarded-host': req.headers.get('x-forwarded-host') ?? '',
    }),
  );

  const refusedSince = await appsRefusedSince();
  if (refusedSince) headers.set(APPS_BEFORE_HEADER, refusedSince.toISOString());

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
  { baseUrl, token }: { baseUrl: string; token: string },
): Promise<Response> => {
  const { pathname, search } = new URL(req.url);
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
    answer = await fetch(`${baseUrl.replace(/\/$/, '')}${pathname}${search}`, {
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer(),
      headers: await forwardedHeaders(req, token),
      method: req.method,
      redirect: 'manual',
      // The service gives back what it has claimed for a browser that goes away.
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch (error) {
    return unavailable(reasonOf(error));
  }
  if (answer.status === 401 && answer.headers.get('x-lobe-oidc-refused'))
    return unavailable('it does not accept OIDC_SERVICE_TOKEN');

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
