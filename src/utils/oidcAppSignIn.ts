import { BUSINESS_OIDC_APP_SIGN_INS, type BusinessOidcAppSignIn } from '@lobechat/business-const';

/** The app whose OIDC client is `clientId`, when that app has sign-in pages of its own. */
export const findAppSignIn = (clientId: unknown): BusinessOidcAppSignIn | undefined =>
  typeof clientId === 'string' && clientId
    ? BUSINESS_OIDC_APP_SIGN_INS.find((app) => app.clientIds.includes(clientId))
    : undefined;

/**
 * Whether `pathname` is an OIDC authorization, or the step of one that began on the OIDC service's
 * own domain. Both name the client in `client_id`.
 */
export const isAuthorizationPath = (pathname: string) =>
  pathname === '/oidc/auth' || pathname.startsWith('/oidc/app-sign-in/');

/**
 * The app whose OIDC authorization `path` continues, when that app has sign-in pages of its own.
 * Accepts a relative path or an absolute URL; only the pathname and `client_id` are read.
 */
export const findAppSignInForAuthorization = (path: string): BusinessOidcAppSignIn | undefined => {
  try {
    const url = new URL(path, 'http://localhost');
    if (!isAuthorizationPath(url.pathname)) return;
    return findAppSignIn(url.searchParams.get('client_id'));
  } catch {
    return;
  }
};

/** The app and page that `pathname` shows, for the titles of those pages. */
export const findAppSignInPage = (
  pathname: string,
): { app: BusinessOidcAppSignIn; page: 'signIn' | 'signUp' } | undefined => {
  for (const app of BUSINESS_OIDC_APP_SIGN_INS) {
    if (pathname === app.signInPath) return { app, page: 'signIn' };
    if (pathname === app.signUpPath) return { app, page: 'signUp' };
  }
};

/**
 * The app whose sign-in flow an auth page is part of: the app's own sign-in and sign-up pages,
 * and any auth page (`/signin`, `/verify-email`, ...) whose `callbackUrl` continues the app's
 * authorization.
 */
export const findAppSignInForAuthPage = (
  pathname: string,
  search: string,
): BusinessOidcAppSignIn | undefined => {
  const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const callbackUrl = new URLSearchParams(search).get('callbackUrl');

  return (
    findAppSignInPage(path)?.app ??
    (callbackUrl ? findAppSignInForAuthorization(callbackUrl) : undefined)
  );
};

/**
 * The app whose authorization an email link continues. Better Auth puts the page to open after
 * the link in its `callbackURL` query parameter.
 */
export const findAppSignInForEmailLink = (link: string): BusinessOidcAppSignIn | undefined => {
  try {
    const callbackURL = new URL(link).searchParams.get('callbackURL');
    return callbackURL ? findAppSignInForAuthorization(callbackURL) : undefined;
  } catch {
    return;
  }
};

/** Every app sign-in and sign-up page; they are public like `/signin` and `/signup`. */
export const APP_SIGN_IN_PAGE_PATHS: string[] = BUSINESS_OIDC_APP_SIGN_INS.flatMap((app) => [
  app.signInPath,
  app.signUpPath,
]);

/** Where a signed-out visitor goes to sign in before continuing to `callbackPath`. */
export const resolveSignInPath = (callbackPath: string): string =>
  findAppSignInForAuthorization(callbackPath)?.signInPath ?? '/signin';
