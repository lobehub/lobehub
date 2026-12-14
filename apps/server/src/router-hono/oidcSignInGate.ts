import type { MiddlewareHandler } from 'hono';

import { auth } from '@/auth';
import { appEnv } from '@/envs/app';
import { markAppSignInStarted } from '@/libs/oidc-provider/appSignIn';
import { resolveSignInPath } from '@/utils/oidcAppSignIn';

// Protocol endpoints a client reads before, or without, a browser session; every other /oidc path
// needs one and sends a signed-out browser to sign in first.
const PUBLIC_OIDC_PATHS = new Set([
  '/oidc/.well-known/openid-configuration',
  '/oidc/acceptance/callback',
  '/oidc/device/auth',
  '/oidc/handoff',
  '/oidc/jwks',
  '/oidc/me',
  '/oidc/reg',
  '/oidc/token',
  '/oidc/token/introspection',
  '/oidc/token/revocation',
]);

export const isPublicOidcPath = (pathname: string) =>
  PUBLIC_OIDC_PATHS.has(pathname) || pathname.startsWith('/oidc/interaction/');

export const oidcSignInGate = (): MiddlewareHandler => async (c, next) => {
  const url = new URL(c.req.url);
  if (isPublicOidcPath(url.pathname)) return next();

  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (session?.user) return next();

  const origin = appEnv.APP_URL || url.origin;
  const callbackUrl = new URL(`${url.pathname}${url.search}`, origin);
  const signInUrl = new URL(resolveSignInPath(`${url.pathname}${url.search}`), origin);
  signInUrl.searchParams.set('callbackUrl', callbackUrl.toString());
  const hl = url.searchParams.get('hl');
  if (hl) signInUrl.searchParams.set('hl', hl);

  return markAppSignInStarted(
    new Response(null, { headers: { location: signInUrl.toString() }, status: 302 }),
    callbackUrl,
  );
};
