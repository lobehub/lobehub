import { BUSINESS_OIDC_APP_SIGN_INS, type BusinessOidcAppSignIn } from '@lobechat/business-const';

/** The app whose OIDC client is `clientId`, when that app has sign-in pages of its own. */
export const findAppSignIn = (clientId: unknown): BusinessOidcAppSignIn | undefined =>
  typeof clientId === 'string' && clientId
    ? BUSINESS_OIDC_APP_SIGN_INS.find((app) => app.clientIds.includes(clientId))
    : undefined;

/**
 * The app whose OIDC authorization `path` continues, when that app has sign-in pages of its own.
 * Accepts a relative path or an absolute URL; only the pathname and `client_id` are read.
 */
export const findAppSignInForAuthorization = (path: string): BusinessOidcAppSignIn | undefined => {
  try {
    const url = new URL(path, 'http://localhost');
    if (url.pathname !== '/oidc/auth') return;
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

/** Every app sign-in and sign-up page; they are public like `/signin` and `/signup`. */
export const APP_SIGN_IN_PAGE_PATHS: string[] = BUSINESS_OIDC_APP_SIGN_INS.flatMap((app) => [
  app.signInPath,
  app.signUpPath,
]);

/** Where a signed-out visitor goes to sign in before continuing to `callbackPath`. */
export const resolveSignInPath = (callbackPath: string): string =>
  findAppSignInForAuthorization(callbackPath)?.signInPath ?? '/signin';
