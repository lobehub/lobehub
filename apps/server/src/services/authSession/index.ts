import type { LobeChatDatabase } from '@lobechat/database';
import { session as authSessions, users } from '@lobechat/database/schemas';
import { and, desc, eq, gt } from 'drizzle-orm';
import { UAParser } from 'ua-parser-js';

import { auth } from '@/auth';
import { revokeOIDCArtifactsByUserId } from '@/libs/oidc-provider/access-control';

interface SessionStore {
  deleteSession: (token: string) => Promise<void>;
  deleteUserSessions: (userId: string) => Promise<void>;
}

export interface UserSessionItem {
  browser?: string;
  createdAt: Date;
  deviceType: 'desktop' | 'mobile' | 'tablet';
  id: string;
  ipAddress: string | null;
  isCurrent: boolean;
  lastActiveAt: Date;
  os?: string;
}

const describeUserAgent = (userAgent: string | null) => {
  const result = new UAParser(userAgent ?? undefined).getResult();
  const deviceType: UserSessionItem['deviceType'] =
    result.device.type === 'mobile'
      ? 'mobile'
      : result.device.type === 'tablet'
        ? 'tablet'
        : 'desktop';

  return {
    browser: result.browser.name || undefined,
    deviceType,
    os: [result.os.name, result.os.version].filter(Boolean).join(' ') || undefined,
  };
};

const getBetterAuthSessionStore = async (): Promise<SessionStore> =>
  (await auth.$context).internalAdapter;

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

/**
 * Lists the user's unexpired sign-ins on the web and mobile app, most recently active first.
 * Tokens never leave the server; a session is addressed by its id.
 */
export const listUserSessions = async (
  db: LobeChatDatabase,
  userId: string,
  currentSessionId?: string,
): Promise<UserSessionItem[]> => {
  const rows = await db
    .select({
      createdAt: authSessions.createdAt,
      id: authSessions.id,
      ipAddress: authSessions.ipAddress,
      updatedAt: authSessions.updatedAt,
      userAgent: authSessions.userAgent,
    })
    .from(authSessions)
    .where(and(eq(authSessions.userId, userId), gt(authSessions.expiresAt, new Date())))
    .orderBy(desc(authSessions.updatedAt));

  const sessions = rows.map((row) => ({
    ...describeUserAgent(row.userAgent),
    createdAt: row.createdAt,
    id: row.id,
    // Unspecified addresses (`::`, `0.0.0.0`) say nothing about where a session is.
    ipAddress: row.ipAddress && /[1-9a-f]/i.test(row.ipAddress) ? row.ipAddress : null,
    isCurrent: row.id === currentSessionId,
    lastActiveAt: row.updatedAt,
  }));

  // The device in hand first, then the rest by recent activity.
  return sessions.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));
};

/**
 * Signs one of the user's own sessions out, from the database and Redis.
 *
 * Returns:
 * - `false` when no such session belongs to the user, so another user's id is never revealed
 */
export const revokeUserSession = async (
  db: LobeChatDatabase,
  userId: string,
  sessionId: string,
  options: { getSessionStore?: () => Promise<SessionStore> } = {},
) => {
  const [row] = await db
    .select({ token: authSessions.token })
    .from(authSessions)
    .where(and(eq(authSessions.id, sessionId), eq(authSessions.userId, userId)))
    .limit(1);
  if (!row) return false;

  const sessionStore = await (options.getSessionStore ?? getBetterAuthSessionStore)();
  await sessionStore.deleteSession(row.token);

  return true;
};
