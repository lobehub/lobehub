import { accessTokenTTL } from './acceptanceReview';

// Clients created by users are third-party apps: a leaked access token should
// stop working within the hour, and they hold refresh tokens to renew it.
export const USER_CLIENT_ACCESS_TOKEN_TTL = 60 * 60;

export const defaultAccessTokenTTL = (
  token: { clientId?: string; resourceServer?: { accessTokenTTL?: number } },
  fallback: number,
) =>
  accessTokenTTL(
    token,
    token.clientId?.startsWith('lca_') ? USER_CLIENT_ACCESS_TOKEN_TTL : fallback,
  );
