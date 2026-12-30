// @vitest-environment node
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { genericOAuth } from 'better-auth/plugins';
import { describe, expect, it } from 'vitest';

import { resolveTrustedSSOProviders } from '../utils/server';

const BASE_URL = 'http://localhost:3000';
const PROVIDER_ID = 'custom-oauth';
const EMAIL = 'user@example.com';

/**
 * Mirrors the `account.accountLinking` options `defineConfig` passes to Better Auth, so these
 * tests exercise the library's real linking decision for an SSO sign-in whose email matches an
 * existing, verified account.
 */
const createAuth = ({
  providerEmailVerified,
  trustedProvidersEnv,
}: {
  providerEmailVerified: boolean;
  trustedProvidersEnv?: string;
}) => {
  const db: Record<string, any[]> = { account: [], session: [], user: [], verification: [] };
  const auth = betterAuth({
    account: {
      accountLinking: {
        allowDifferentEmails: true,
        enabled: true,
        trustedProviders: resolveTrustedSSOProviders([PROVIDER_ID], trustedProvidersEnv),
      },
    },
    baseURL: BASE_URL,
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    plugins: [
      genericOAuth({
        config: [
          {
            authorizationUrl: 'https://provider.example.com/authorize',
            clientId: 'test-client',
            clientSecret: 'test-client-secret',
            getToken: async () => ({ accessToken: 'fixture-access-token' }),
            getUserInfo: async () => ({
              email: EMAIL,
              emailVerified: providerEmailVerified,
              id: 'provider-subject',
              name: 'SSO User',
            }),
            pkce: false,
            providerId: PROVIDER_ID,
            redirectURI: `${BASE_URL}/api/auth/callback/${PROVIDER_ID}`,
          },
        ],
      }),
    ],
    secret: 'test-secret-test-secret-test-secret',
  });

  return { auth, db };
};

const cookies = (headers: Headers) =>
  headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');

const createVerifiedUser = async ({ auth, db }: ReturnType<typeof createAuth>) => {
  await auth.api.signUpEmail({
    body: { email: EMAIL, name: 'User', password: 'password-123456' },
  });
  db.user[0].emailVerified = true;
};

const signInWithProvider = async (auth: ReturnType<typeof createAuth>['auth']) => {
  const response = await auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-in/social`, {
      body: JSON.stringify({ callbackURL: `${BASE_URL}/profile`, provider: PROVIDER_ID }),
      headers: { 'content-type': 'application/json', 'origin': BASE_URL },
      method: 'POST',
    }),
  );
  expect(response.status).toBe(200);
  const authorizationURL = new URL((await response.json()).url);

  const callbackURL = new URL(`${BASE_URL}/api/auth/callback/${PROVIDER_ID}`);
  callbackURL.searchParams.set('code', 'fixture-code');
  callbackURL.searchParams.set('state', authorizationURL.searchParams.get('state')!);
  const callback = await auth.handler(
    new Request(callbackURL, { headers: { cookie: cookies(response.headers) } }),
  );
  expect(callback.status).toBe(302);

  return new URL(callback.headers.get('location')!);
};

const linkedProviderAccounts = (db: Record<string, any[]>) =>
  db.account.filter((account) => account.providerId === PROVIDER_ID);

describe('SSO account linking by email', () => {
  it('does not link an unverified provider email to an existing account by default', async () => {
    const instance = createAuth({ providerEmailVerified: false });
    await createVerifiedUser(instance);
    const sessionsBefore = instance.db.session.length;

    const location = await signInWithProvider(instance.auth);

    expect(location.searchParams.get('error')).toBe('account_not_linked');
    expect(linkedProviderAccounts(instance.db)).toHaveLength(0);
    expect(instance.db.session).toHaveLength(sessionsBefore);
  });

  it('links a verified provider email to the existing account', async () => {
    const instance = createAuth({ providerEmailVerified: true });
    await createVerifiedUser(instance);

    const location = await signInWithProvider(instance.auth);

    expect(location.toString()).toBe(`${BASE_URL}/profile`);
    expect(instance.db.user).toHaveLength(1);
    expect(linkedProviderAccounts(instance.db)).toMatchObject([{ userId: instance.db.user[0].id }]);
  });

  it('links an unverified provider email only when the operator trusts the provider', async () => {
    const instance = createAuth({
      providerEmailVerified: false,
      trustedProvidersEnv: PROVIDER_ID,
    });
    await createVerifiedUser(instance);

    const location = await signInWithProvider(instance.auth);

    expect(location.toString()).toBe(`${BASE_URL}/profile`);
    expect(linkedProviderAccounts(instance.db)).toMatchObject([{ userId: instance.db.user[0].id }]);
  });
});
