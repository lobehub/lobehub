import { LOBOT_OIDC_CLIENT_IDS } from '@lobechat/const/desktop';

/** Product name shown on Lobot's own sign-in pages, which are not part of the LobeHub brand. */
export const LOBOT_APP_NAME = 'Lobot';

/**
 * Lobot's entry page: a signed-out user authorizing a Lobot app lands here instead of the
 * generic `/signin`. It lives under `/signin` (and the sign-up page under `/signup`) because
 * the public gateway routes only those prefixes to the auth app on the shared origin.
 */
export const LOBOT_SIGNIN_PATH = '/signin/lobot';

/** Lobot's account creation page, reached from the entry page. */
export const LOBOT_SIGNUP_PATH = '/signup/lobot';

/**
 * Whether `path` continues an OIDC authorization for a Lobot app. Accepts a relative path or
 * an absolute URL; only the pathname and `client_id` are read.
 */
export const isLobotAuthorization = (path: string): boolean => {
  try {
    const url = new URL(path, 'http://localhost');
    return (
      url.pathname === '/oidc/auth' &&
      LOBOT_OIDC_CLIENT_IDS.includes(url.searchParams.get('client_id') ?? '')
    );
  } catch {
    return false;
  }
};

/** Where a signed-out visitor goes to sign in before continuing to `callbackPath`. */
export const resolveSignInPath = (callbackPath: string): string =>
  isLobotAuthorization(callbackPath) ? LOBOT_SIGNIN_PATH : '/signin';
