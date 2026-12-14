// @vitest-environment node
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { type BetterAuthPlugin } from 'better-auth/types';
import { describe, expect, it, vi } from 'vitest';

import { resetPasswordEmailBinding } from './reset-password-email-binding';

const BASE_URL = 'http://localhost:3000';
const PASSWORD = 'password-123456';
const NEW_PASSWORD = 'new-password-123456';

const createMemoryStorage = () => {
  const store = new Map<string, string>();
  return {
    delete: async (key: string) => {
      store.delete(key);
    },
    get: async (key: string) => store.get(key) ?? null,
    getAndDelete: async (key: string) => {
      const value = store.get(key) ?? null;
      store.delete(key);
      return value;
    },
    set: async (key: string, value: string) => {
      store.set(key, value);
    },
  };
};

/**
 * A real Better Auth instance with the production reset-password and change-email setup, so the
 * test runs Better Auth's own token and email-change flows instead of asserting hook wiring.
 */
const createAuth = ({
  plugins = [resetPasswordEmailBinding()],
  secondaryStorage = false,
}: { plugins?: BetterAuthPlugin[]; secondaryStorage?: boolean } = {}) => {
  const db: Record<string, any[]> = { account: [], session: [], user: [], verification: [] };
  const resetTokens: string[] = [];
  const verificationUrls: string[] = [];

  const auth = betterAuth({
    baseURL: BASE_URL,
    database: memoryAdapter(db),
    emailAndPassword: {
      enabled: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: vi.fn(async ({ token }: { token: string }) => {
        resetTokens.push(token);
      }),
    },
    emailVerification: {
      sendVerificationEmail: vi.fn(async ({ url }: { url: string }) => {
        verificationUrls.push(url);
      }),
    },
    plugins,
    secret: 'test-secret-test-secret-test-secret',
    ...(secondaryStorage && { secondaryStorage: createMemoryStorage() }),
    user: { changeEmail: { enabled: true } },
  });

  return { auth, db, resetTokens, verificationUrls };
};

type TestAuth = ReturnType<typeof createAuth>;

const signUp = async ({ auth }: TestAuth, email: string) => {
  const result = await auth.api.signUpEmail({
    body: { email, name: email, password: PASSWORD },
    returnHeaders: true,
  });
  const cookie = result.headers.get('set-cookie')?.match(/better-auth\.session_token=[^;]+/)?.[0];
  if (!cookie) throw new Error(`Sign-up for ${email} returned no session cookie`);

  return new Headers({ cookie, origin: BASE_URL });
};

const requestReset = async ({ auth, resetTokens }: TestAuth, email: string) => {
  await auth.api.requestPasswordReset({ body: { email } });
  const token = resetTokens.at(-1);
  if (!token) throw new Error('No reset token was sent');
  return token;
};

const changeEmail = async (
  { auth, verificationUrls }: TestAuth,
  headers: Headers,
  newEmail: string,
) => {
  await auth.api.changeEmail({ body: { newEmail }, headers });
  const url = verificationUrls.at(-1);
  if (!url) throw new Error('No change-email verification was sent');

  const token = new URL(url).searchParams.get('token')!;
  await auth.api.verifyEmail({ query: { token } });
};

const resetPassword = ({ auth }: TestAuth, token: string) =>
  auth.api.resetPassword({ body: { newPassword: NEW_PASSWORD, token } });

const signIn = ({ auth }: TestAuth, email: string, password: string) =>
  auth.api.signInEmail({ body: { email, password } });

describe.each([
  ['database', false],
  ['secondary storage', true],
])('resetPasswordEmailBinding (%s verification storage)', (_name, secondaryStorage) => {
  it('lets a reset link change the password while the account keeps its address', async () => {
    const instance = createAuth({ secondaryStorage });
    await signUp(instance, 'owner@example.com');

    const token = await requestReset(instance, 'owner@example.com');

    await expect(resetPassword(instance, token)).resolves.toEqual({ status: true });
    await expect(signIn(instance, 'owner@example.com', NEW_PASSWORD)).resolves.toBeTruthy();
  });

  it('rejects a reset link sent to the previous address after the account address changed', async () => {
    const instance = createAuth({ secondaryStorage });
    const headers = await signUp(instance, 'old@example.com');
    const token = await requestReset(instance, 'old@example.com');

    await changeEmail(instance, headers, 'new@example.com');

    await expect(resetPassword(instance, token)).rejects.toMatchObject({
      body: { code: 'INVALID_TOKEN' },
    });
    await expect(signIn(instance, 'new@example.com', PASSWORD)).resolves.toBeTruthy();
  });

  it('accepts a reset link requested for the new address', async () => {
    const instance = createAuth({ secondaryStorage });
    const headers = await signUp(instance, 'old@example.com');
    await changeEmail(instance, headers, 'new@example.com');

    const token = await requestReset(instance, 'new@example.com');

    await expect(resetPassword(instance, token)).resolves.toEqual({ status: true });
  });

  it('reports the stale link as invalid when it is opened', async () => {
    const instance = createAuth({ secondaryStorage });
    const headers = await signUp(instance, 'old@example.com');
    const token = await requestReset(instance, 'old@example.com');
    await changeEmail(instance, headers, 'new@example.com');

    const response = await instance.auth.handler(
      new Request(`${BASE_URL}/api/auth/reset-password/${token}?callbackURL=/reset`),
    );

    expect(response.headers.get('location')).toContain('error=INVALID_TOKEN');
  });
});

describe('without resetPasswordEmailBinding', () => {
  it('Better Auth alone keeps the previous address link usable', async () => {
    const instance = createAuth({ plugins: [] });
    const headers = await signUp(instance, 'old@example.com');
    const token = await requestReset(instance, 'old@example.com');

    await changeEmail(instance, headers, 'new@example.com');

    await expect(resetPassword(instance, token)).resolves.toEqual({ status: true });
  });
});
