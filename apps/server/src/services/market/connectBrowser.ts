import { createHash, randomBytes } from 'node:crypto';

import { parse, serialize } from 'cookie';
import debug from 'debug';

import { auth } from '@/auth';
import { appEnv } from '@/envs/app';
import { generateTrustedClientToken } from '@/libs/trusted-client';
import { buildSignInRedirect } from '@/server/router-hono/signInRedirect';

import { getMarketServerBaseUrl } from './baseUrl';

/**
 * The app's half of connecting a Market OAuth account.
 *
 * Market hands out a link to `/oauth/market/start` instead of one to the provider,
 * so whoever opens it is first checked against the account that asked for it. Only
 * then does Market send them to the provider, and what the provider answers is
 * accepted only from the same sign-in and the same browser. Without this, anybody
 * opening a shared link would connect their own provider account to someone else.
 */
const log = debug('lobe-server:market:connect');

const COOKIE_MAX_AGE = 600;
const EXCHANGE_TIMEOUT_MS = 30_000;
const SUCCESS_PATH = '/oauth/callback/success';
const PROVIDER_PATTERN = /^[\da-z-]{1,64}$/;
const HANDOFF_PATTERN = /^[\w-]{1,12288}$/;
const FLOW_ID_PATTERN = /^[\da-f]{24}$/;
const BROWSER_NONCE_PATTERN = /^[\da-f]{64}$/;

const privateHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

/** Keys of `error.reason.*` in the `oauth` namespace. */
type FailureReason =
  | 'market_connect_account_mismatch'
  | 'market_connect_expired'
  | 'market_connect_failed'
  | 'market_connect_unavailable';

const appOrigin = () => new URL(appEnv.APP_URL).origin;

const redirect = (target: string) =>
  new Response(null, { headers: { ...privateHeaders, Location: target }, status: 303 });

const failureUrl = (reason: FailureReason) => {
  const url = new URL('/oauth/callback/error', appOrigin());
  url.searchParams.set('reason', reason);
  return url.href;
};

const fail = (reason: FailureReason) => redirect(failureUrl(reason));

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

// Market derives the same id from the nonce, to say which flow it is answering.
const flowId = (browser: string) => digest(browser).slice(0, 24);

const isSecure = () => appOrigin().startsWith('https:');

const cookieName = (id: string) => `${isSecure() ? '__Host-' : ''}market_connect_${id}`;

const flowCookie = (id: string, value: string) =>
  serialize(cookieName(id), value, {
    httpOnly: true,
    maxAge: value ? COOKIE_MAX_AGE : 0,
    path: '/',
    sameSite: 'lax',
    secure: isSecure(),
  });

// Not from the cookie cache: a session signed out elsewhere must not finish a connection.
const readSession = async (request: Request) => {
  const session = await auth.api.getSession({
    headers: request.headers,
    query: { disableCookieCache: true, disableRefresh: true },
  });

  return session?.session.id && session.user.id ? session : undefined;
};

type BrowserSession = NonNullable<Awaited<ReturnType<typeof readSession>>>;

const exchange = async (
  session: BrowserSession,
  provider: string,
  browser: string,
  handoff: { intent: string } | { receipt: string },
) => {
  const trustToken = generateTrustedClientToken({
    email: session.user.email,
    name: session.user.name || undefined,
    userId: session.user.id,
  });
  if (!trustToken) throw new Error('Trusted client authentication is not configured');

  const action = 'intent' in handoff ? 'start' : 'complete';
  return fetch(new URL(`/api/connect/${provider}/${action}`, getMarketServerBaseUrl()), {
    body: JSON.stringify({
      ...handoff,
      browser_binding: browser,
      session_binding: digest(JSON.stringify([session.user.id, session.session.id])),
    }),
    headers: {
      'accept': 'application/json',
      'content-type': 'application/json',
      'x-lobe-trust-token': trustToken,
    },
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
  });
};

/** The link Market gives out: check who opened it, then go on to the provider. */
export const startMarketConnect = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const provider = url.searchParams.get('provider') ?? '';
  const intent = url.searchParams.get('intent') ?? '';
  if (!PROVIDER_PATTERN.test(provider) || !HANDOFF_PATTERN.test(intent)) {
    return fail('market_connect_expired');
  }

  try {
    const session = await readSession(request);
    if (!session) return buildSignInRedirect(url);

    const browser = randomBytes(32).toString('hex');
    const response = await exchange(session, provider, browser, { intent });
    const result: { authorize_url?: string; error?: { code?: string } } = await response
      .json()
      .catch(() => ({}));

    if (!response.ok || !result.authorize_url) {
      log(
        'start refused: provider=%s status=%d code=%s',
        provider,
        response.status,
        result.error?.code,
      );
      if (response.status >= 500) return fail('market_connect_unavailable');
      return fail(
        result.error?.code === 'CONNECT_ACCOUNT_MISMATCH'
          ? 'market_connect_account_mismatch'
          : 'market_connect_expired',
      );
    }

    const next = redirect(result.authorize_url);
    next.headers.append('Set-Cookie', flowCookie(flowId(browser), browser));
    return next;
  } catch (error) {
    console.error('[MarketConnect] failed to start:', error);
    return fail('market_connect_unavailable');
  }
};

/**
 * Where Market returns to. The provider's answer is in the fragment, which stays
 * out of logs and referrers, so the page has to post it back itself.
 */
export const marketConnectCallbackPage = (): Response => {
  const nonce = randomBytes(16).toString('base64');
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>LobeHub</title></head><body>
<form method="post" hidden><input name="flow"><input name="provider"><input name="receipt"></form>
<script nonce="${nonce}">
const fragment = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, '', location.pathname);
const form = document.forms[0];
for (const name of ['flow', 'provider', 'receipt']) form.elements[name].value = fragment.get(name) || '';
form.submit();
</script></body></html>`,
    {
      headers: {
        ...privateHeaders,
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
        'Content-Type': 'text/html; charset=utf-8',
        // With `no-referrer` the browser would post `Origin: null`.
        'Referrer-Policy': 'same-origin',
      },
    },
  );
};

const escapeAttribute = (value: string) =>
  value.replaceAll(/["&'<>]/g, (char) => `&#${char.codePointAt(0)};`);

// A page rather than a redirect: `form-action 'self'` also applies to where a form
// post is redirected, and a self-hosted app is on another origin.
const continueTo = (target: string) =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>LobeHub</title><meta http-equiv="refresh" content="0;url=${escapeAttribute(target)}"></head></html>`,
    {
      headers: {
        ...privateHeaders,
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        'Content-Type': 'text/html; charset=utf-8',
      },
    },
  );

/** Hand the provider's answer to Market, from the browser and sign-in that started. */
export const completeMarketConnect = async (request: Request): Promise<Response> => {
  // The Origin must be the app's own: another site must not be able to post an answer here.
  if (request.headers.get('origin') !== appOrigin()) return fail('market_connect_expired');

  const form = new URLSearchParams(await request.text());
  const flow = form.get('flow') ?? '';
  const provider = form.get('provider') ?? '';
  const receipt = form.get('receipt') ?? '';
  const browser = FLOW_ID_PATTERN.test(flow)
    ? parse(request.headers.get('cookie') ?? '')[cookieName(flow)]
    : undefined;
  if (
    !browser ||
    !BROWSER_NONCE_PATTERN.test(browser) ||
    flowId(browser) !== flow ||
    !PROVIDER_PATTERN.test(provider) ||
    !HANDOFF_PATTERN.test(receipt)
  ) {
    return fail('market_connect_expired');
  }

  const finish = (response: Response) => {
    response.headers.append('Set-Cookie', flowCookie(flow, ''));
    return response;
  };

  try {
    const session = await readSession(request);
    if (!session) return finish(fail('market_connect_expired'));

    const response = await exchange(session, provider, browser, { receipt });
    const result: { redirectUrl?: string; success?: boolean } = await response
      .json()
      .catch(() => ({}));

    const back = result.redirectUrl ? new URL(result.redirectUrl) : undefined;
    // The success page only knows how to announce a success.
    const hasOwnFailurePage =
      back && !(back.origin === appOrigin() && back.pathname === SUCCESS_PATH);
    if (!result.success && !hasOwnFailurePage) {
      log('complete refused: provider=%s status=%d', provider, response.status);
      return finish(
        fail(response.status === 400 ? 'market_connect_expired' : 'market_connect_failed'),
      );
    }

    if (back) return finish(continueTo(back.href));

    const success = new URL(SUCCESS_PATH, appOrigin());
    success.searchParams.set('provider', provider);
    return finish(redirect(success.href));
  } catch (error) {
    console.error('[MarketConnect] failed to complete:', error);
    return finish(fail('market_connect_unavailable'));
  }
};
