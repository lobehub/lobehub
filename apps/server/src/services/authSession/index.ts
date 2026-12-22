import type { LobeChatDatabase } from '@lobechat/database';
import { users } from '@lobechat/database/schemas';
import { eq } from 'drizzle-orm';

import { revokeOIDCArtifactsByUserId } from '@/libs/oidc-provider/access-control';

interface SessionStore {
  deleteUserSessions: (userId: string) => Promise<void>;
}

const getBetterAuthSessionStore = async (): Promise<SessionStore> => {
  const { auth } = await import('@/auth');
  const context = await auth.$context;

  return context.internalAdapter;
};

/**
 * Signs a user out everywhere, including the device that asks.
 *
 * Use when:
 * - The user suspects a stolen session cookie or token and wants every copy to stop working
 *
 * Expects:
 * - The caller to be the person themselves; a stolen cookie is a copy of the current session,
 *   so the current session is revoked too and the caller must sign in again
 *
 * Returns:
 * - The revocation time. Effects, in order:
 *   1. `users.sessions_revoked_at` is set, so every client-issued OIDC access token minted
 *      before now (desktop, mobile, CLI, third-party apps) is rejected on its next request
 *   2. OIDC grants, refresh tokens and provider sessions are deleted, so no client can mint a
 *      replacement token
 *   3. Every Better Auth session is deleted from the database and Redis. A browser holding the
 *      signed `session_data` cookie cache can still pass for at most its `maxAge` (2 minutes)
 */
export const signOutAllDevices = async (
  db: LobeChatDatabase,
  userId: string,
  options: { getSessionStore?: () => Promise<SessionStore>; now?: Date } = {},
) => {
  const revokedAt = options.now ?? new Date();

  await db.update(users).set({ sessionsRevokedAt: revokedAt }).where(eq(users.id, userId));
  await revokeOIDCArtifactsByUserId(db, userId);

  const sessionStore = await (options.getSessionStore ?? getBetterAuthSessionStore)();
  await sessionStore.deleteUserSessions(userId);

  return { revokedAt };
};
