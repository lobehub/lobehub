import { serverDB } from '@lobechat/database';
import debug from 'debug';
import { type NextRequest, NextResponse } from 'next/server';

import { withNoStore } from '@/app/(backend)/middleware/cacheControl';
import { auth } from '@/auth';
import { authEnv } from '@/envs/auth';
import { hasAppSignIn } from '@/libs/oidc-provider/appSignIn';
import {
  clearCurrentOIDCSession,
  type OIDCSessionCookieContext,
} from '@/libs/oidc-provider/session-cleanup';
import { OIDCService } from '@/server/services/oidc';

const log = debug('lobe-oidc:app-switch-account');

const seeOther = (location: string) =>
  new NextResponse(null, { headers: { location }, status: 303 });

/**
 * Signing out is the one thing a forged form could make this route do, so take the button only
 * from LobeHub's own pages. Browsers without Fetch Metadata fall back to Better Auth's own origin
 * check on the sign-out below.
 */
const isCrossSite = (request: NextRequest) => {
  const site = request.headers.get('sec-fetch-site');
  return !!site && site !== 'same-origin';
};

/**
 * Restart an app authorization with another account. The app may have no account switcher, so
 * the confirmation page offers one: sign out of LobeHub, then send the browser back to the same
 * authorization, which now lands on the app's sign-in page and returns to the app after sign-in.
 */
async function switchAccount(request: NextRequest, props: { params: Promise<{ uid: string }> }) {
  if (!authEnv.ENABLE_OIDC) return new NextResponse(null, { status: 404 });
  if (isCrossSite(request)) return new NextResponse(null, { status: 403 });

  const { uid } = await props.params;
  const consentPage = `/oauth/consent/${encodeURIComponent(uid)}`;

  let authorization: string;
  try {
    const oidcService = await OIDCService.initialize();
    const details = await oidcService.getInteractionDetails(uid);
    if (details.uid !== uid || !hasAppSignIn(details.params.client_id as string | undefined)) {
      return seeOther(consentPage);
    }

    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(details.params)) {
      // Multi-valued parameters such as `resource` arrive as arrays.
      for (const item of Array.isArray(value) ? value : [value]) {
        if (typeof item === 'string') query.append(key, item);
      }
    }
    authorization = `/oidc/auth?${query}`;
  } catch (error) {
    log('Cannot restart the authorization for %s: %O', uid, error);
    return seeOther(consentPage);
  }

  // Through the auth handler rather than `auth.api.signOut`, so the sign-out also gets its origin
  // check and the expiry of legacy host-only session cookies, like the app's own sign-out.
  const signOut = await auth.handler(
    new Request(new URL('/api/auth/sign-out', request.url), {
      headers: request.headers,
      method: 'POST',
    }),
  );
  if (!signOut.ok) {
    log('Sign-out refused for %s: %d', uid, signOut.status);
    return seeOther(consentPage);
  }

  // The provider keeps its own session; drop it too so the next sign-in cannot resume the old
  // account when the sign-in hook that normally clears it does not run.
  const oidcCookies: Parameters<OIDCSessionCookieContext['setCookie']>[] = [];
  await clearCurrentOIDCSession(serverDB, {
    getCookie: (name) => request.cookies.get(name)?.value ?? null,
    setCookie: (...args) => oidcCookies.push(args),
  }).catch((error) => log('Cannot clear the OIDC session for %s: %O', uid, error));

  const response = seeOther(authorization);
  for (const cookie of oidcCookies) response.cookies.set(...cookie);
  // Raw headers last: `response.cookies.set` rewrites Set-Cookie and would drop them.
  signOut.headers.getSetCookie().forEach((cookie) => response.headers.append('set-cookie', cookie));
  return response;
}

// Session-bound sign-out redirect: never cache it.
export async function POST(request: NextRequest, props: { params: Promise<{ uid: string }> }) {
  return withNoStore(await switchAccount(request, props));
}
