import { createHmac, timingSafeEqual } from 'node:crypto';

import { authEnv } from '@/envs/auth';
import { appendSetCookie } from '@/server/utils/routeRequest';
import { findAppSignIn, isAuthorizationPath } from '@/utils/oidcAppSignIn';

/**
 * Interaction route for apps with sign-in pages of their own. Someone who signed in on an app's
 * sign-in page did it to use that app, so asking them to confirm again is redundant: this route
 * finishes that authorization on the server. Anyone else (already signed in before the app's
 * sign-in started) is sent on to the confirmation page, which shows the account they are about to
 * use.
 */
export const APP_SIGN_IN_PATH = '/oidc/app-sign-in';

/**
 * Records that a signed-out browser started an app authorization, and which one. The value is
 * signed with `AUTH_SECRET`, so neither a crafted link nor a cookie written from a sibling
 * subdomain can make an already signed-in browser skip confirmation.
 */
export const APP_SIGN_IN_STARTED_COOKIE = 'oidc_app_sign_in_started';

/** Long enough to create an account and verify its email, short enough not to linger. */
const STARTED_MAX_AGE_SECONDS = 30 * 60;

/**
 * How recent the web session must be. Signing in on the app's page returns to the authorization
 * within seconds; an older session was created somewhere else (say, a normal LobeHub sign-in
 * after abandoning an app link someone else sent), and a later visit to that same link must
 * still ask for confirmation.
 */
const SIGNED_IN_MAX_AGE_MS = 5 * 60 * 1000;

interface AppSignInStarted {
  /** When the browser was sent to sign in, in milliseconds. */
  at: number;
  /** The client that asked, so one client's record cannot authorize another. */
  clientId: string;
  /** The authorization's `state`, so the record matches only that authorization. */
  state: string;
}

export const hasAppSignIn = (clientId: unknown) => !!findAppSignIn(clientId);

const sign = (payload: string, secret: string) =>
  createHmac('sha256', secret).update(payload).digest('base64url');

/** `<base64url JSON>.<HMAC>`; `undefined` without a secret, which keeps the confirmation page. */
const encodeStarted = (started: AppSignInStarted) => {
  const secret = authEnv.AUTH_SECRET;
  if (!secret) return;
  const payload = Buffer.from(JSON.stringify(started)).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
};

const appAuthorization = (authorizationUrl: URL) => {
  if (!isAuthorizationPath(authorizationUrl.pathname)) return;
  const clientId = authorizationUrl.searchParams.get('client_id') ?? undefined;
  const state = authorizationUrl.searchParams.get('state');
  if (!clientId || !hasAppSignIn(clientId) || !state) return;
  return { clientId, state };
};

/**
 * Mark a signed-out app authorization on its way to the sign-in page. Other redirects, and an
 * authorization without `state`, are left unmarked and keep the confirmation page.
 */
export const markAppSignInStarted = <T extends Response>(
  response: T,
  authorizationUrl: URL,
  { cookieDomain, now = Date.now() }: { cookieDomain?: string; now?: number } = {},
) => {
  const authorization = appAuthorization(authorizationUrl);
  if (!authorization) return response;
  const value = encodeStarted({ at: now, ...authorization });
  if (!value) return response;

  appendSetCookie(response, APP_SIGN_IN_STARTED_COOKIE, value, {
    ...(cookieDomain ? { domain: cookieDomain } : {}),
    httpOnly: true,
    maxAge: STARTED_MAX_AGE_SECONDS,
    path: '/',
    sameSite: 'lax',
    secure: authorizationUrl.protocol === 'https:',
  });
  return response;
};

export const clearAppSignInStarted = <T extends Response>(response: T) => {
  appendSetCookie(response, APP_SIGN_IN_STARTED_COOKIE, '', { expires: new Date(0) });
  return response;
};

const parseStarted = (value: string | undefined): AppSignInStarted | undefined => {
  const secret = authEnv.AUTH_SECRET;
  if (!value || !secret) return;
  const [payload, signature, ...rest] = value.split('.');
  if (!payload || !signature || rest.length > 0) return;

  const expected = Buffer.from(sign(payload, secret));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return;

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (
      typeof parsed?.at === 'number' &&
      typeof parsed?.clientId === 'string' &&
      typeof parsed?.state === 'string' &&
      parsed.state
    ) {
      return parsed;
    }
  } catch {
    // A malformed value just means no record.
  }
};

/**
 * Whether the web session was created during this app authorization: the browser was signed
 * out when it started, and the session is newer than that and only minutes old.
 */
export const signedInDuringAppAuthorization = ({
  clientId,
  cookie,
  sessionCreatedAt,
  state,
}: {
  clientId: unknown;
  cookie: string | undefined;
  sessionCreatedAt: Date | string | undefined;
  state: unknown;
}) => {
  const started = parseStarted(cookie);
  if (!started || started.clientId !== clientId || started.state !== state) return false;
  const now = Date.now();
  if (now - started.at > STARTED_MAX_AGE_SECONDS * 1000) return false;
  if (!sessionCreatedAt) return false;
  const createdAt = new Date(sessionCreatedAt).getTime();
  return createdAt >= started.at && now - createdAt <= SIGNED_IN_MAX_AGE_MS;
};
