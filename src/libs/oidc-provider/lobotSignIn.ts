import { LOBOT_OIDC_CLIENT_IDS } from '@lobechat/const/desktop';
import type { NextResponse } from 'next/server';

/**
 * Interaction route for Lobot apps. Someone who signed in to LobeHub inside a Lobot sign-in did
 * it to use Lobot, so asking them to confirm again is redundant: this route finishes that
 * authorization on the server. Anyone else (already signed in before the Lobot sign-in started)
 * is sent on to the confirmation page, which shows the account they are about to use.
 */
export const LOBOT_SIGN_IN_PATH = '/oidc/lobot-sign-in';

/**
 * Records that a signed-out browser started a Lobot authorization, and which one. Only the server
 * sets it, so a link crafted elsewhere cannot make an already signed-in browser skip confirmation.
 */
export const LOBOT_SIGN_IN_STARTED_COOKIE = 'lobot_sign_in_started';

/** Long enough to create an account and verify its email, short enough not to linger. */
const STARTED_MAX_AGE_SECONDS = 30 * 60;

interface LobotSignInStarted {
  /** When the browser was sent to sign in, in milliseconds. */
  at: number;
  /** The authorization's `state`, so the record matches only that authorization. */
  state: string;
}

export const isLobotClient = (clientId: string | undefined) =>
  !!clientId && LOBOT_OIDC_CLIENT_IDS.includes(clientId);

const lobotAuthorizationState = (authorizationUrl: URL) => {
  if (authorizationUrl.pathname !== '/oidc/auth') return;
  if (!isLobotClient(authorizationUrl.searchParams.get('client_id') ?? undefined)) return;
  return authorizationUrl.searchParams.get('state') || undefined;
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
  const state = lobotAuthorizationState(authorizationUrl);
  if (!state) return response;

  // Through `response.cookies`: a raw Set-Cookie header would be dropped the next time anything
  // else on the way out sets a cookie with that API.
  response.cookies.set(
    LOBOT_SIGN_IN_STARTED_COOKIE,
    JSON.stringify({ at: now, state } satisfies LobotSignInStarted),
    {
      httpOnly: true,
      maxAge: STARTED_MAX_AGE_SECONDS,
      path: '/',
      sameSite: 'lax',
      secure: authorizationUrl.protocol === 'https:',
    },
  );
  return response;
};

export const clearLobotSignInStarted = (response: NextResponse) => {
  response.cookies.delete(LOBOT_SIGN_IN_STARTED_COOKIE);
  return response;
};

const parseStarted = (value: string | undefined): LobotSignInStarted | undefined => {
  if (!value) return;
  try {
    const parsed = JSON.parse(value);
    if (typeof parsed?.at === 'number' && typeof parsed?.state === 'string') return parsed;
  } catch {
    // A malformed value just means no record.
  }
};

/**
 * Whether the web session was created during this Lobot authorization: the browser was signed
 * out when it started, and the session is newer than that.
 */
export const signedInDuringLobotAuthorization = ({
  cookie,
  sessionCreatedAt,
  state,
}: {
  cookie: string | undefined;
  sessionCreatedAt: Date | string | undefined;
  state: unknown;
}) => {
  const started = parseStarted(cookie);
  if (!started || typeof state !== 'string' || started.state !== state) return false;
  if (Date.now() - started.at > STARTED_MAX_AGE_SECONDS * 1000) return false;
  if (!sessionCreatedAt) return false;
  return new Date(sessionCreatedAt).getTime() >= started.at;
};
