/**
 * postMessage type the OAuth callback page (`/oauth/callback/success`)
 * sends back to the opener so the connect flow knows the popup is done.
 */
export const LOBEHUB_SKILL_AUTH_SUCCESS_MESSAGE = 'LOBEHUB_SKILL_AUTH_SUCCESS';

/**
 * The same, for a sign-in to one more account of a connected provider. Apart, as
 * the surfaces listening for the first one would take it for theirs.
 */
export const LOBEHUB_SKILL_ACCOUNT_SUCCESS_MESSAGE = 'LOBEHUB_SKILL_ACCOUNT_AUTH_SUCCESS';
export const LOBEHUB_SKILL_ACCOUNT_FAILURE_MESSAGE = 'LOBEHUB_SKILL_ACCOUNT_AUTH_FAILURE';
