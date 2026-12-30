// @vitest-environment node
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deferredSessionRefresh } from './plugins/deferred-session-refresh';
import { sessionOptions } from './session-options';

const BASE_URL = 'http://localhost:3000';

/**
 * "Sign out of all devices" calls `internalAdapter.deleteUserSessions`. This pins what that
 * does to a stolen cookie on a real Better Auth instance with the production session options.
 */
const createAuth = () => {
  const db: Record<string, any[]> = { account: [], session: [], user: [], verification: [] };
  const auth = betterAuth({
    baseURL: BASE_URL,
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    plugins: [deferredSessionRefresh()],
    secret: 'test-secret-test-secret-test-secret',
    session: sessionOptions,
  });

  return { auth, db };
};

const getCookie = (setCookie: string | null, name: string) => {
  const match = setCookie?.match(new RegExp(`(?:^|,\\s*)(better-auth\\.${name}=[^;]+)`));
  return match?.[1];
};

const credentials = { email: 'user@example.com', password: 'password-123456' };

describe('sign out of all devices', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T05:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('revokes every session, including a copied cookie of the current one', async () => {
    const { auth, db } = createAuth();
    const signUp = await auth.api.signUpEmail({
      body: { ...credentials, name: 'User' },
      returnHeaders: true,
    });
    const userId = signUp.response.user.id;
    // The attacker holds an exact copy of this cookie.
    const currentCookie = getCookie(signUp.headers.get('set-cookie'), 'session_token')!;

    const otherDevice = await auth.api.signInEmail({ body: credentials, returnHeaders: true });
    const otherCookie = getCookie(otherDevice.headers.get('set-cookie'), 'session_token')!;
    expect(db.session).toHaveLength(2);

    const sessionOf = (cookie: string) =>
      auth.api.getSession({ headers: new Headers({ cookie, origin: BASE_URL }) });
    expect((await sessionOf(currentCookie))?.user.id).toBe(userId);

    await (await auth.$context).internalAdapter.deleteUserSessions(userId);

    expect(db.session).toHaveLength(0);
    expect(await sessionOf(currentCookie)).toBeNull();
    expect(await sessionOf(otherCookie)).toBeNull();
  });

  it('lets a signed session_data cache outlive revocation for at most its maxAge', async () => {
    const { auth } = createAuth();
    const signUp = await auth.api.signUpEmail({
      body: { ...credentials, name: 'User' },
      returnHeaders: true,
    });
    const userId = signUp.response.user.id;
    const sessionCookie = getCookie(signUp.headers.get('set-cookie'), 'session_token')!;

    // The browser's GET /get-session writes the cookie cache.
    const getResponse = await auth.handler(
      new Request(`${BASE_URL}/api/auth/get-session`, {
        headers: { cookie: sessionCookie, origin: BASE_URL },
      }),
    );
    const sessionDataCookie = getCookie(getResponse.headers.get('set-cookie'), 'session_data');
    expect(sessionDataCookie).toBeDefined();
    const cachedHeaders = new Headers({
      cookie: `${sessionCookie}; ${sessionDataCookie}`,
      origin: BASE_URL,
    });

    await (await auth.$context).internalAdapter.deleteUserSessions(userId);

    // Known residual window: the cache is trusted until it expires.
    expect((await auth.api.getSession({ headers: cachedHeaders }))?.user.id).toBe(userId);

    vi.setSystemTime(new Date(Date.now() + (sessionOptions.cookieCache.maxAge + 1) * 1000));
    expect(await auth.api.getSession({ headers: cachedHeaders })).toBeNull();
  });
});
