import type { LobeChatDatabase } from '@lobechat/database';
import {
  oidcAccessTokens,
  oidcAuthorizationCodes,
  oidcDeviceCodes,
  oidcGrants,
  oidcRefreshTokens,
  oidcSessions,
  users,
} from '@lobechat/database/schemas';
import { GrantService } from '@lobechat/proto/oidc';
import { eq } from 'drizzle-orm';

import { oidcServiceClient } from './service';

export const OIDC_USER_INACTIVE_ERROR_MESSAGE = 'OIDC user is no longer active';

export class OIDCUserInactiveError extends Error {
  readonly code = 'UNAUTHORIZED';

  constructor() {
    super(OIDC_USER_INACTIVE_ERROR_MESSAGE);
    this.name = 'OIDCUserInactiveError';
  }
}

export const isOIDCUserInactiveError = (error: unknown) => error instanceof OIDCUserInactiveError;

interface OIDCUserBanState {
  banExpires: Date | null;
  banned: boolean | null;
}

export const isOIDCUserBanned = (user: OIDCUserBanState, now = new Date()) => {
  if (!user.banned) return false;

  return !user.banExpires || user.banExpires > now;
};

const OIDC_USER_ARTIFACT_TABLES = [
  oidcAccessTokens,
  oidcAuthorizationCodes,
  oidcRefreshTokens,
  oidcDeviceCodes,
  oidcGrants,
  oidcSessions,
] as const;

type OIDCUserArtifactTable = (typeof OIDC_USER_ARTIFACT_TABLES)[number];

/**
 * Revokes database-backed OIDC artifacts for a user.
 *
 * JWT access tokens are stateless and remain valid until runtime user-status
 * checks reject them, but deleting these rows prevents refresh/session flows
 * from minting replacement tokens after the account is disabled.
 */
export const revokeOIDCArtifactsByUserId = async (db: LobeChatDatabase, userId: string) => {
  const service = oidcServiceClient(GrantService);
  if (service) {
    try {
      await service.revokeUser({ accountId: userId });
      return;
    } catch (error) {
      // Signing out everywhere must not wait for the service. It keeps its state in these tables.
      console.error('[OIDC] The service could not revoke a user, deleting the rows here:', error);
    }
  }

  await db.transaction(async (tx) => {
    const deleteByUserId = async (table: OIDCUserArtifactTable) =>
      tx.delete(table).where(eq(table.userId, userId));

    await Promise.all(OIDC_USER_ARTIFACT_TABLES.map(deleteByUserId));
  });
};

interface AssertOIDCUserActiveOptions {
  /** The token's `iat` claim, in seconds since the epoch. */
  issuedAt?: number;
}

/**
 * Whether a token was issued before the user signed out of all devices.
 *
 * `iat` only has second precision, so a token minted in the same second as the revocation
 * is still accepted; otherwise a sign-in right after "sign out everywhere" could be rejected.
 */
export const isIssuedBeforeSessionsRevoked = (
  issuedAt: number | undefined,
  sessionsRevokedAt: Date | null,
) => {
  if (!sessionsRevokedAt || typeof issuedAt !== 'number' || !Number.isFinite(issuedAt))
    return false;

  return issuedAt < Math.floor(sessionsRevokedAt.getTime() / 1000);
};

/**
 * The `iat` that "sign out of all devices" applies to.
 *
 * Only tokens a client obtained through the OIDC flows are cut off. Tokens LobeHub mints for
 * itself carry a `purpose` (sandbox runs, operation callbacks, device gateway) and stay valid,
 * so signing out does not break agent runs already in flight.
 */
export const revocableIssuedAt = (tokenData: { iat?: unknown; purpose?: unknown }) => {
  if (tokenData.purpose) return undefined;

  return typeof tokenData.iat === 'number' ? tokenData.iat : undefined;
};

/**
 * Rejects stateless OIDC access tokens once their subject is no longer active, or once the
 * user signed out of all devices after the token was issued.
 */
export const assertOIDCUserActive = async (
  db: LobeChatDatabase,
  userId: string,
  options: AssertOIDCUserActiveOptions = {},
) => {
  const [user] = await db
    .select({
      banExpires: users.banExpires,
      banned: users.banned,
      id: users.id,
      sessionsRevokedAt: users.sessionsRevokedAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (
    !user ||
    isOIDCUserBanned(user) ||
    isIssuedBeforeSessionsRevoked(options.issuedAt, user.sessionsRevokedAt ?? null)
  ) {
    throw new OIDCUserInactiveError();
  }
};
