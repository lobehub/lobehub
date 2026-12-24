import type { MiddlewareHandler } from 'hono';

import { auth } from '@/auth';
import { honoExtensions } from '@/server/router-hono/extensions';
import { buildSignInRedirect } from '@/server/router-hono/signInRedirect';

// Protocol endpoints a client reads before, or without, a browser session; every other /oidc path
// needs one and sends a signed-out browser to sign in first.
const PUBLIC_OIDC_PATHS = new Set([
  '/oidc/.well-known/openid-configuration',
  '/oidc/acceptance/callback',
  '/oidc/handoff',
  '/oidc/jwks',
  '/oidc/me',
  '/oidc/reg',
  '/oidc/token',
  '/oidc/token/introspection',
  '/oidc/token/revocation',
]);

/**
 * A device (the CLI) starts its flow by posting here without a browser session. Opened in a
 * browser the same path renders the device-code form, which stores a session that needs a user,
 * so any other method signs in first like the form's own page does.
 */
const DEVICE_AUTHORIZATION_PATH = '/oidc/device/auth';
const DEVICE_AUTHORIZATION_PUBLIC_METHODS = new Set(['OPTIONS', 'POST']);

export const isPublicOidcPath = (pathname: string, method: string) =>
  PUBLIC_OIDC_PATHS.has(pathname) ||
  (pathname === DEVICE_AUTHORIZATION_PATH && DEVICE_AUTHORIZATION_PUBLIC_METHODS.has(method)) ||
  pathname.startsWith('/oidc/interaction/') ||
  (honoExtensions.publicPaths ?? []).some((pattern) => pattern.test(pathname));

export const oidcSignInGate = (): MiddlewareHandler => async (c, next) => {
  const url = new URL(c.req.url);
  if (isPublicOidcPath(url.pathname, c.req.method)) return next();

  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (session?.user) return next();

  return buildSignInRedirect(url);
};
