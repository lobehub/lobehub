// @vitest-environment node
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { username } from 'better-auth/plugins';
import { type BetterAuthOptions, type BetterAuthPlugin } from 'better-auth/types';
import { describe, expect, it, vi } from 'vitest';

import { sessionOptions } from '../session-options';
import { resetPasswordEmailBinding } from './reset-password-email-binding';
import { usernameSignIn } from './username-sign-in';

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
    increment: async (key: string) => {
      const value = Number(store.get(key) ?? 0) + 1;
      store.set(key, String(value));
      return value;
    },
    set: async (key: string, value: string) => {
      store.set(key, value);
    },
  };
};

/**
 * The memory adapter with its rollback removed. The production Drizzle adapter runs without
 * transactions, so whatever a reset wrote before it was rejected stays written.
 */
const memoryAdapterWithoutTransactions =
  (db: Record<string, any[]>) =>
  (options: BetterAuthOptions): ReturnType<ReturnType<typeof memoryAdapter>> => {
    const adapter = memoryAdapter(db)(options);
    return {
      ...adapter,
      options: {
        ...adapter.options,
        adapterConfig: { ...adapter.options!.adapterConfig, transaction: false },
      },
      transaction: (callback) => callback(adapter),
    };
  };

/**
 * A real Better Auth instance with the production reset-password and change-email setup, so the
 * test runs Better Auth's own token and email-change flows instead of asserting hook wiring.
 */
const createAuth = ({
  databaseHooks,
  onHashPassword,
  plugins = [resetPasswordEmailBinding()],
  secondaryStorage = false,
}: {
  databaseHooks?: BetterAuthOptions['databaseHooks'];
  /** Runs while Better Auth hashes a password, i.e. between the reset checks and the write. */
  onHashPassword?: () => Promise<void>;
  plugins?: BetterAuthPlugin[];
  secondaryStorage?: boolean;
} = {}) => {
  const db: Record<string, any[]> = { account: [], session: [], user: [], verification: [] };
  const resetTokens: string[] = [];
  const resetRecipients: string[] = [];
  const verificationUrls: string[] = [];

  const auth = betterAuth({
    baseURL: BASE_URL,
    database: memoryAdapterWithoutTransactions(db),
    databaseHooks,
    emailAndPassword: {
      enabled: true,
      password: {
        hash: async (password) => {
          await onHashPassword?.();
          return hashPassword(password);
        },
        verify: verifyPassword,
      },
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: vi.fn(
        async ({ token, user }: { token: string; user: { email: string } }) => {
          resetTokens.push(token);
          resetRecipients.push(user.email);
        },
      ),
    },
    emailVerification: {
      sendVerificationEmail: vi.fn(async ({ url }: { url: string }) => {
        verificationUrls.push(url);
      }),
    },
    plugins,
    secret: 'test-secret-test-secret-test-secret',
    session: sessionOptions,
    ...(secondaryStorage && { secondaryStorage: createMemoryStorage() }),
    user: { changeEmail: { enabled: true } },
  });

  return { auth, db, resetRecipients, resetTokens, verificationUrls };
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

/** Move the account to another address directly, as a concurrent verified email change would. */
const setEmail = async ({ auth }: TestAuth, userId: string, email: string) => {
  const context = await auth.$context;
  await context.internalAdapter.updateUser(userId, { email });
};

const signIn = ({ auth }: TestAuth, email: string, password: string) =>
  auth.api.signInEmail({ body: { email, password } });

describe.each([
  ['database', false],
  ['secondary storage', true],
])('resetPasswordEmailBinding (%s verification storage)', (_name, secondaryStorage) => {
  it('lets a reset link change the password while the account keeps its address', async () => {
    const instance = createAuth({ secondaryStorage });
    const headers = await signUp(instance, 'owner@example.com');

    const token = await requestReset(instance, 'owner@example.com');

    await expect(resetPassword(instance, token)).resolves.toEqual({ status: true });
    await expect(instance.auth.api.getSession({ headers })).resolves.toBeNull();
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

  it('checks the address once however many sessions the reset revokes', async () => {
    const userLookupsDuringReset = async (extraSessions: number) => {
      const instance = createAuth({ secondaryStorage });
      await signUp(instance, 'owner@example.com');
      for (let i = 0; i < extraSessions; i++) await signIn(instance, 'owner@example.com', PASSWORD);
      expect(instance.db.session).toHaveLength(extraSessions + 1);
      const token = await requestReset(instance, 'owner@example.com');

      const { internalAdapter } = await instance.auth.$context;
      const findUserById = vi.spyOn(internalAdapter, 'findUserById');
      await resetPassword(instance, token);
      expect(instance.db.session).toHaveLength(0);
      return findUserById.mock.calls.length;
    };

    expect(await userLookupsDuringReset(4)).toBe(await userLookupsDuringReset(0));
  });

  it('binds a link requested by username to the account address', async () => {
    const instance = createAuth({
      plugins: [username(), usernameSignIn(), resetPasswordEmailBinding()],
      secondaryStorage,
    });
    await signUp(instance, 'owner@example.com');
    instance.db.user[0].username = 'owner';

    const token = await requestReset(instance, 'owner');

    expect(instance.resetRecipients.at(-1)).toBe('owner@example.com');
    await expect(resetPassword(instance, token)).resolves.toEqual({ status: true });
  });

  it('rejects a stale query token when the body token is an empty string', async () => {
    const instance = createAuth({ secondaryStorage });
    const headers = await signUp(instance, 'old@example.com');
    const token = await requestReset(instance, 'old@example.com');
    await changeEmail(instance, headers, 'new@example.com');

    await expect(
      instance.auth.api.resetPassword({
        body: { newPassword: NEW_PASSWORD, token: '' },
        query: { token },
      }),
    ).rejects.toMatchObject({ body: { code: 'INVALID_TOKEN' } });
    await expect(signIn(instance, 'new@example.com', PASSWORD)).resolves.toBeTruthy();
  });

  it('binds the link to the address it is mailed to when the address changes mid-request', async () => {
    let changed = false;
    const instance: TestAuth = createAuth({
      databaseHooks: {
        verification: {
          create: {
            // After Better Auth looked the user up by the old address, before the token is stored.
            before: async (verification) => {
              if (changed || !verification.identifier.startsWith('reset-password:')) return;
              changed = true;
              await setEmail(instance, verification.value, 'new@example.com');
            },
          },
        },
      },
      secondaryStorage,
    });
    await signUp(instance, 'old@example.com');

    const token = await requestReset(instance, 'old@example.com');

    expect(instance.resetRecipients.at(-1)).toBe('old@example.com');
    await expect(resetPassword(instance, token)).rejects.toMatchObject({
      body: { code: 'INVALID_TOKEN' },
    });
    await expect(signIn(instance, 'new@example.com', PASSWORD)).resolves.toBeTruthy();
  });

  it('rejects the reset when the address changes after the link was checked', async () => {
    let changeEmailDuringReset = false;
    let userId = '';
    const instance: TestAuth = createAuth({
      onHashPassword: async () => {
        if (!changeEmailDuringReset) return;
        changeEmailDuringReset = false;
        await setEmail(instance, userId, 'new@example.com');
      },
      secondaryStorage,
    });
    const headers = await signUp(instance, 'old@example.com');
    userId = instance.db.user[0].id;
    const token = await requestReset(instance, 'old@example.com');

    changeEmailDuringReset = true;
    await expect(resetPassword(instance, token)).rejects.toMatchObject({
      body: { code: 'INVALID_TOKEN' },
    });
    expect(changeEmailDuringReset).toBe(false);
    // A rejected reset must not sign the user out: Better Auth revokes sessions before it writes
    // the password.
    expect(instance.db.session).toHaveLength(1);
    await expect(instance.auth.api.getSession({ headers })).resolves.toBeTruthy();
    await expect(signIn(instance, 'new@example.com', PASSWORD)).resolves.toBeTruthy();
    await expect(signIn(instance, 'new@example.com', NEW_PASSWORD)).rejects.toBeTruthy();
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
