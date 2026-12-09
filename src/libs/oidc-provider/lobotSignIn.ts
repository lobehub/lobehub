import { createHmac, timingSafeEqual } from 'node:crypto';

import { LOBOT_OIDC_CLIENT_IDS } from '@lobechat/const/desktop';
import type { NextResponse } from 'next/server';

import { authEnv } from '@/envs/auth';

/**
 * Interaction route for Lobot apps. Someone who signed in to LobeHub inside a Lobot sign-in did
 * it to use Lobot, so asking them to confirm again is redundant: this route finishes that
 * authorization on the server. Anyone else (already signed in before the Lobot sign-in started)
 * is sent on to the confirmation page, which shows the account they are about to use.
 */
export const LOBOT_SIGN_IN_PATH = '/oidc/lobot-sign-in';

/**
 * Records that a signed-out browser started a Lobot authorization, and which one. The value is
 * signed with `AUTH_SECRET`, so neither a crafted link nor a cookie written from a sibling
 * subdomain can make an already signed-in browser skip confirmation.
 */
export const LOBOT_SIGN_IN_STARTED_COOKIE = 'lobot_sign_in_started';

/** Long enough to create an account and verify its email, short enough not to linger. */
const STARTED_MAX_AGE_SECONDS = 30 * 60;

/**
 * How recent the web session must be. Signing in on the Lobot page returns to the authorization
 * within seconds; an older session was created somewhere else (say, a normal LobeHub sign-in
 * after abandoning a Lobot link someone else sent), and a later visit to that same link must
 * still ask for confirmation.
 */
const SIGNED_IN_MAX_AGE_MS = 5 * 60 * 1000;

interface LobotSignInStarted {
  /** When the browser was sent to sign in, in milliseconds. */
  at: number;
  /** The Lobot app that asked, so one app's record cannot authorize the other. */
  clientId: string;
  /** The authorization's `state`, so the record matches only that authorization. */
  state: string;
}

export const isLobotClient = (clientId: string | undefined) =>
  !!clientId && LOBOT_OIDC_CLIENT_IDS.includes(clientId);

const sign = (payload: string, secret: string) =>
  createHmac('sha256', secret).update(payload).digest('base64url');

/** `<base64url JSON>.<HMAC>`; `undefined` without a secret, which keeps the confirmation page. */
const encodeStarted = (started: LobotSignInStarted) => {
  const secret = authEnv.AUTH_SECRET;
  if (!secret) return;
  const payload = Buffer.from(JSON.stringify(started)).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
};

const lobotAuthorization = (authorizationUrl: URL) => {
  if (authorizationUrl.pathname !== '/oidc/auth') return;
  const clientId = authorizationUrl.searchParams.get('client_id') ?? undefined;
  const state = authorizationUrl.searchParams.get('state');
  if (!clientId || !isLobotClient(clientId) || !state) return;
  return { clientId, state };
};

/**
 * Mark a signed-out Lobot authorization on its way to the sign-in page. Other redirects, and an
 * authorization without `state`, are left unmarked and keep the confirmation page.
 */
export const markLobotSignInStarted = (
  response: NextResponse,
  authorizationUrl: URL,
  now = Date.now(),
) => {
  const authorization = lobotAuthorization(authorizationUrl);
  if (!authorization) return response;
  const value = encodeStarted({ at: now, ...authorization });
  if (!value) return response;

  // Through `response.cookies`: a raw Set-Cookie header would be dropped the next time anything
  // else on the way out sets a cookie with that API.
  response.cookies.set(LOBOT_SIGN_IN_STARTED_COOKIE, value, {
    httpOnly: true,
    maxAge: STARTED_MAX_AGE_SECONDS,
    path: '/',
    sameSite: 'lax',
    secure: authorizationUrl.protocol === 'https:',
  });
  return response;
};

export const clearLobotSignInStarted = (response: NextResponse) => {
  response.cookies.delete(LOBOT_SIGN_IN_STARTED_COOKIE);
  return response;
};

const parseStarted = (value: string | undefined): LobotSignInStarted | undefined => {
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
 * Whether the web session was created during this Lobot authorization: the browser was signed
 * out when it started, and the session is newer than that and only minutes old.
 */
export const signedInDuringLobotAuthorization = ({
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
