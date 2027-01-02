import type { LobeChatDatabase } from '@lobechat/database';
import { oidcSessions } from '@lobechat/database/schemas';
import { InteractionService } from '@lobechat/proto/oidc';
import { eq } from 'drizzle-orm';

import {
  OIDC_SESSION_COOKIE_NAME,
  OIDC_SESSION_COOKIE_NAMES,
  verifyOIDCCookieSignature,
} from './cookies';
import { oidcServiceClient } from './service';

export interface OIDCSessionCookieContext {
  getCookie: (name: string) => string | null;
  setCookie: (
    name: string,
    value: string,
    options: { expires: Date; httpOnly: boolean; path: string },
  ) => unknown;
}

type OIDCSessionCookieResult =
  { status: 'invalid' } | { status: 'missing' } | { sessionId: string; status: 'valid' };

const expireOIDCSessionCookies = (context: OIDCSessionCookieContext) => {
  for (const name of OIDC_SESSION_COOKIE_NAMES) {
    context.setCookie(name, '', {
      expires: new Date(0),
      httpOnly: true,
      path: '/',
    });
  }
};

const getOIDCSessionCookie = (context: OIDCSessionCookieContext): OIDCSessionCookieResult => {
  const sessionId = context.getCookie(OIDC_SESSION_COOKIE_NAME);
  if (!sessionId) return { status: 'missing' };

  const signature = context.getCookie(`${OIDC_SESSION_COOKIE_NAME}.sig`);
  if (!signature || !verifyOIDCCookieSignature(OIDC_SESSION_COOKIE_NAME, sessionId, signature)) {
    expireOIDCSessionCookies(context);
    return { status: 'invalid' };
  }

  return { sessionId, status: 'valid' };
};

/** Leaves it to the OIDC service, which keeps the sessions and checks its own cookies. */
const clearThroughService = async (
  service: NonNullable<ReturnType<typeof oidcServiceClient<typeof InteractionService>>>,
  context: OIDCSessionCookieContext,
  unlessAccountId?: string,
) => {
  const value = context.getCookie(OIDC_SESSION_COOKIE_NAME);
  if (!value) return { cleared: false, expireCookies: false };

  const signature = context.getCookie(`${OIDC_SESSION_COOKIE_NAME}.sig`) ?? '';
  const result = await service
    .clearSession({ session: { signature, value }, unlessAccountId })
    .catch((error) => {
      // The session may outlive the outage. This browser must not go on with it.
      expireOIDCSessionCookies(context);
      throw error;
    });
  if (result.expireCookies) expireOIDCSessionCookies(context);
  return result;
};

/**
 * Clears the signed OIDC session referenced by the current browser.
 */
export const clearCurrentOIDCSession = async (
  db: LobeChatDatabase,
  context: OIDCSessionCookieContext,
) => {
  const service = oidcServiceClient(InteractionService);
  if (service) return (await clearThroughService(service, context)).cleared;

  const cookie = getOIDCSessionCookie(context);
  if (cookie.status !== 'valid') return false;

  await db.delete(oidcSessions).where(eq(oidcSessions.id, cookie.sessionId));
  expireOIDCSessionCookies(context);

  return true;
};

/**
 * Clears a stale OIDC session before Better Auth establishes a different user session.
 *
 * Only the session referenced by the current browser is removed. Sessions on other devices and
 * persistent grants remain untouched. A session that belongs to nobody yet is kept: a browser
 * that opens a device-code link before signing in holds the provider session carrying that form's
 * xsrf secret, and the authorization it confirms after signing in needs it. The provider issues
 * that session a new identifier once an account signs in through it.
 */
export const clearMismatchedOIDCSession = async (
  db: LobeChatDatabase,
  userId: string,
  context: OIDCSessionCookieContext | null,
) => {
  if (!context) return false;

  const service = oidcServiceClient(InteractionService);
  if (service) return (await clearThroughService(service, context, userId)).expireCookies;

  const cookie = getOIDCSessionCookie(context);
  if (cookie.status === 'missing') return false;
  if (cookie.status === 'invalid') return true;

  const [session] = await db
    .select({ userId: oidcSessions.userId })
    .from(oidcSessions)
    .where(eq(oidcSessions.id, cookie.sessionId))
    .limit(1);

  if (session?.userId === userId) return false;
  if (session && !session.userId) return false;

  if (session) {
    await db.delete(oidcSessions).where(eq(oidcSessions.id, cookie.sessionId));
  }

  expireOIDCSessionCookies(context);
  return true;
};
