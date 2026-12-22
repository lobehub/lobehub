import { serverDB } from '@lobechat/database';
import { getUserAuth } from '@lobechat/utils/server';
import debug from 'debug';

import type { OIDCSessionCookieContext } from '@/libs/oidc-provider/session-cleanup';
import { clearCurrentOIDCSession } from '@/libs/oidc-provider/session-cleanup';
import { appendSetCookie, type RouteRequest } from '@/server/utils/routeRequest';

const log = debug('lobe-oidc:clear-session');

/**
 * POST /oidc/clear-session
 *
 * Clears the OIDC Provider session for the **current browser** only.
 *
 * Called by the frontend before `signOut()` so that when the user signs in
 * as a different account and an OIDC client later triggers `/authorize`,
 * the provider won't silently reuse the stale session that still points to
 * the old accountId.
 *
 * Session verification and cleanup are delegated to the shared OIDC session service.
 */
export async function POST(request: RouteRequest) {
  try {
    // Ensure the caller is authenticated (still has a valid better-auth session)
    const { userId } = await getUserAuth();
    if (!userId) {
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    }

    const cookieWrites: Parameters<OIDCSessionCookieContext['setCookie']>[] = [];
    const cleared = await clearCurrentOIDCSession(serverDB, {
      getCookie: (name) => request.cookies.get(name)?.value ?? null,
      setCookie: (...args) => cookieWrites.push(args),
    });
    const response = Response.json({ ok: true, cleared });

    for (const cookieWrite of cookieWrites) {
      appendSetCookie(response, ...cookieWrite);
    }

    log('OIDC session cleanup completed: cleared=%s', cleared);
    return response;
  } catch (error) {
    log('Error clearing OIDC session: %O', error);
    // Non-fatal — don't block the sign-out flow
    return Response.json({ ok: true, cleared: false, error: 'internal' });
  }
}
