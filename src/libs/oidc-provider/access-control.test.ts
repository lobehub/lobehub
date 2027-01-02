// @vitest-environment node
import {
  oidcAccessTokens,
  oidcAuthorizationCodes,
  oidcDeviceCodes,
  oidcGrants,
  oidcRefreshTokens,
  oidcSessions,
} from '@lobechat/database/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  assertOIDCUserActive,
  isIssuedBeforeSessionsRevoked,
  isOIDCUserInactiveError,
  OIDC_USER_INACTIVE_ERROR_MESSAGE,
  OIDCUserInactiveError,
  revocableIssuedAt,
  revokeOIDCArtifactsByUserId,
} from './access-control';

const mocks = vi.hoisted(() => ({
  service: undefined as undefined | { revokeUser: () => unknown },
}));
vi.mock('./service', () => ({ oidcServiceClient: () => mocks.service }));

describe('OIDC access control', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('revokeOIDCArtifactsByUserId', () => {
    it('deletes the rows itself when the OIDC service cannot', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const db = { transaction: vi.fn() };
      const revoke = () =>
        revokeOIDCArtifactsByUserId(
          db as unknown as Parameters<typeof revokeOIDCArtifactsByUserId>[0],
          'user-1',
        );
      try {
        mocks.service = { revokeUser: vi.fn().mockResolvedValue({}) };
        await revoke();
        expect(db.transaction).not.toHaveBeenCalled();

        mocks.service = { revokeUser: vi.fn().mockRejectedValue(new Error('unavailable')) };
        await revoke();
        expect(db.transaction).toHaveBeenCalledOnce();
      } finally {
        mocks.service = undefined;
        error.mockRestore();
      }
    });

    it('deletes all token and session artifacts for a user', async () => {
      const where = vi.fn().mockResolvedValue({ rowCount: 1 });
      const delete_ = vi.fn(() => ({ where }));
      interface TestTransaction {
        delete: typeof delete_;
      }

      const tx: TestTransaction = { delete: delete_ };
      const db = {
        transaction: vi.fn(async (callback: (transaction: TestTransaction) => Promise<void>) =>
          callback(tx),
        ),
      };

      await revokeOIDCArtifactsByUserId(
        db as unknown as Parameters<typeof revokeOIDCArtifactsByUserId>[0],
        'user-1',
      );

      expect(db.transaction).toHaveBeenCalledOnce();
      expect(delete_).toHaveBeenCalledTimes(6);
      expect(delete_).toHaveBeenCalledWith(oidcAccessTokens);
      expect(delete_).toHaveBeenCalledWith(oidcAuthorizationCodes);
      expect(delete_).toHaveBeenCalledWith(oidcRefreshTokens);
      expect(delete_).toHaveBeenCalledWith(oidcDeviceCodes);
      expect(delete_).toHaveBeenCalledWith(oidcGrants);
      expect(delete_).toHaveBeenCalledWith(oidcSessions);
      expect(where).toHaveBeenCalledTimes(6);
    });
  });

  describe('assertOIDCUserActive', () => {
    const createDb = (
      rows: Array<{
        banExpires: Date | null;
        banned: boolean | null;
        id: string;
        sessionsRevokedAt?: Date | null;
      }>,
    ) => {
      const limit = vi.fn().mockResolvedValue(rows);
      const where = vi.fn(() => ({ limit }));
      const from = vi.fn(() => ({ where }));

      return {
        db: {
          select: vi.fn(() => ({ from })),
        },
        from,
        limit,
        where,
      };
    };

    it('passes for an existing active user', async () => {
      const { db } = createDb([{ banExpires: null, banned: false, id: 'user-1' }]);

      await expect(
        assertOIDCUserActive(db as unknown as Parameters<typeof assertOIDCUserActive>[0], 'user-1'),
      ).resolves.toBeUndefined();
    });

    it('rejects a permanently banned user', async () => {
      const { db } = createDb([{ banExpires: null, banned: true, id: 'user-1' }]);
      const promise = assertOIDCUserActive(
        db as unknown as Parameters<typeof assertOIDCUserActive>[0],
        'user-1',
      );

      await expect(promise).rejects.toBeInstanceOf(OIDCUserInactiveError);
      await expect(promise).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        message: OIDC_USER_INACTIVE_ERROR_MESSAGE,
      });
    });

    it('rejects a temporarily banned user before the ban expires', async () => {
      const { db } = createDb([
        { banExpires: new Date(Date.now() + 60_000), banned: true, id: 'user-1' },
      ]);

      await expect(
        assertOIDCUserActive(db as unknown as Parameters<typeof assertOIDCUserActive>[0], 'user-1'),
      ).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        message: OIDC_USER_INACTIVE_ERROR_MESSAGE,
      });
    });

    it('passes for a user whose temporary ban has expired', async () => {
      const { db } = createDb([
        { banExpires: new Date(Date.now() - 60_000), banned: true, id: 'user-1' },
      ]);

      await expect(
        assertOIDCUserActive(db as unknown as Parameters<typeof assertOIDCUserActive>[0], 'user-1'),
      ).resolves.toBeUndefined();
    });

    it('rejects a missing user', async () => {
      const { db } = createDb([]);

      await expect(
        assertOIDCUserActive(
          db as unknown as Parameters<typeof assertOIDCUserActive>[0],
          'missing-user',
        ),
      ).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        message: OIDC_USER_INACTIVE_ERROR_MESSAGE,
      });
    });

    it('rejects a token issued before the user signed out of all devices', async () => {
      const sessionsRevokedAt = new Date('2026-12-22T05:00:00.000Z');
      const { db } = createDb([
        { banExpires: null, banned: false, id: 'user-1', sessionsRevokedAt },
      ]);

      await expect(
        assertOIDCUserActive(
          db as unknown as Parameters<typeof assertOIDCUserActive>[0],
          'user-1',
          {
            issuedAt: sessionsRevokedAt.getTime() / 1000 - 60,
          },
        ),
      ).rejects.toBeInstanceOf(OIDCUserInactiveError);
    });

    it('passes a token issued after the user signed out of all devices', async () => {
      const sessionsRevokedAt = new Date('2026-12-22T05:00:00.000Z');
      const { db } = createDb([
        { banExpires: null, banned: false, id: 'user-1', sessionsRevokedAt },
      ]);

      await expect(
        assertOIDCUserActive(
          db as unknown as Parameters<typeof assertOIDCUserActive>[0],
          'user-1',
          {
            issuedAt: sessionsRevokedAt.getTime() / 1000 + 60,
          },
        ),
      ).resolves.toBeUndefined();
    });

    it('identifies the domain inactive-user error', () => {
      expect(isOIDCUserInactiveError(new OIDCUserInactiveError())).toBe(true);
      expect(isOIDCUserInactiveError(new Error(OIDC_USER_INACTIVE_ERROR_MESSAGE))).toBe(false);
    });
  });

  describe('isIssuedBeforeSessionsRevoked', () => {
    const revokedAt = new Date('2026-12-22T05:00:00.600Z');
    const revokedSecond = Math.floor(revokedAt.getTime() / 1000);

    it('ignores users who never signed out everywhere', () => {
      expect(isIssuedBeforeSessionsRevoked(revokedSecond - 100, null)).toBe(false);
    });

    it('ignores tokens without iat', () => {
      expect(isIssuedBeforeSessionsRevoked(undefined, revokedAt)).toBe(false);
    });

    it('rejects tokens from an earlier second', () => {
      expect(isIssuedBeforeSessionsRevoked(revokedSecond - 1, revokedAt)).toBe(true);
    });

    it('keeps tokens minted in the same second, so an immediate sign-in works', () => {
      expect(isIssuedBeforeSessionsRevoked(revokedSecond, revokedAt)).toBe(false);
    });
  });

  describe('revocableIssuedAt', () => {
    it('returns iat for tokens a client got through the OIDC flows', () => {
      expect(revocableIssuedAt({ iat: 100 })).toBe(100);
    });

    it('skips tokens LobeHub minted for itself', () => {
      expect(revocableIssuedAt({ iat: 100, purpose: 'cli-sandbox' })).toBeUndefined();
      expect(revocableIssuedAt({ iat: 100, purpose: 'hetero-operation' })).toBeUndefined();
    });
  });
});
