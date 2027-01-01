// @vitest-environment node
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { describe, expect, it } from 'vitest';

import { cases, secret, sessions } from './bothLanguages/session.json';

/**
 * The OIDC service in Go reads this cookie too, for the API service
 * (`go/pkg/oidc/internal/website/session.go`, tested with the same cases). This is Better Auth
 * itself, so an upgrade that changes the cookie fails here.
 */
describe('the cookie of a session, in both languages', () => {
  it.each(cases)('$name', async ({ appUrl, cookie, prefix, user }) => {
    const now = new Date();
    const auth = betterAuth({
      advanced: { ...(prefix && { cookiePrefix: prefix }) },
      baseURL: appUrl,
      database: memoryAdapter({
        account: [],
        session: sessions.map(({ expired, token, user: userId }) => ({
          createdAt: now,
          expiresAt: new Date(now.getTime() + (expired ? -60_000 : 3_600_000)),
          id: token,
          token,
          updatedAt: now,
          userId,
        })),
        user: ['ada', 'bob'].map((id) => ({
          createdAt: now,
          email: `${id}@lobehub.test`,
          emailVerified: true,
          id,
          name: id,
          updatedAt: now,
        })),
        verification: [],
      }),
      secret,
    });

    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user.id ?? null).toBe(user);
  });
});
