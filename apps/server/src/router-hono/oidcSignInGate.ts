import type { MiddlewareHandler } from 'hono';

import { auth } from '@/auth';
import { honoExtensions } from '@/server/router-hono/extensions';
import { buildSignInRedirect } from '@/server/router-hono/signInRedirect';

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
  PUBLIC_OIDC_PATHS.has(pathname) ||
  pathname.startsWith('/oidc/interaction/') ||
  (honoExtensions.publicPaths ?? []).some((pattern) => pattern.test(pathname));

export const oidcSignInGate = (): MiddlewareHandler => async (c, next) => {
  const url = new URL(c.req.url);
  if (isPublicOidcPath(url.pathname)) return next();

  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (session?.user) return next();

  return buildSignInRedirect(url);
};
