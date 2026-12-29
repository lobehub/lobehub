import type { TrustedClientUserInfo } from '@/libs/trusted-client';

/** Returns a token that identifies this user to the Market. */
export type TrustedClientTokenIssuer = (userInfo: TrustedClientUserInfo) => Promise<string>;

/**
 * Where a deployment gets its trusted client tokens from, when it does not sign them itself with
 * `MARKET_TRUSTED_CLIENT_SECRET`. The issuer does its own caching, and throws when it cannot
 * issue a token. Default: none.
 */
export const getTrustedClientTokenIssuer = (): TrustedClientTokenIssuer | undefined => undefined;
