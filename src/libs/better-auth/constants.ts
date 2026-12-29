/**
 * Canonical IDs of Better-Auth built-in social providers.
 * Keep this list in sync with provider definitions in `src/libs/better-auth/sso/providers`.
 */
export const BUILTIN_BETTER_AUTH_PROVIDERS = [
  'apple',
  'google',
  'github',
  'cognito',
  'microsoft',
] as const;

/**
 * Provider alias → canonical ID mapping.
 * This is used on the client to normalize configured provider keys.
 */
export const PROVIDER_ALIAS_MAP: Record<string, string> = {
  'microsoft-entra-id': 'microsoft',
};

/**
 * Error code returned by `/change-email` when the new address already belongs to another
 * account. Shared by the server plugin and the profile settings row that localizes it.
 */
export const CHANGE_EMAIL_IN_USE_CODE = 'EMAIL_ALREADY_IN_USE';

/**
 * Error code returned when an email falls outside `AUTH_ALLOWED_EMAILS`, on sign-up and on
 * `/change-email`. Shared by the server plugin and the pages that localize it.
 */
export const EMAIL_NOT_ALLOWED_CODE = 'EMAIL_NOT_ALLOWED';

/**
 * Request header naming the relying party (RP) of a passkey ceremony: `current`, or `legacy` for a
 * passkey created before the deployment changed its RP ID.
 */
export const PASSKEY_RP_HEADER = 'x-passkey-rp';
