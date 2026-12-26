// @vitest-environment node
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EMAIL_NOT_ALLOWED_CODE } from '../constants';
import { emailWhitelist } from './email-whitelist';

const env = vi.hoisted(() => ({ AUTH_ALLOWED_EMAILS: undefined as string | undefined }));

vi.mock('@/envs/auth', () => ({ authEnv: env }));

const BASE_URL = 'http://localhost:3000';
const PASSWORD = 'password-123456';

/**
 * A real Better Auth instance with the production change-email setup (enabled, verification
 * email configured), so the tests exercise Better Auth's own sign-up, change-email and
 * verification-link flows instead of asserting hook wiring.
 */
const createAuth = () => {
  const db: Record<string, any[]> = { account: [], session: [], user: [], verification: [] };
  const sendVerificationEmail = vi.fn(
    async (_data: { url: string; user: { email: string } }, _request?: Request) => {},
  );
  const auth = betterAuth({
    baseURL: BASE_URL,
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    emailVerification: { sendVerificationEmail },
    plugins: [emailWhitelist()],
    secret: 'test-secret-test-secret-test-secret',
    user: { changeEmail: { enabled: true } },
  });

  return { auth, db, sendVerificationEmail };
};

type Auth = ReturnType<typeof createAuth>['auth'];

const signUp = async (auth: Auth, email: string) => {
  const result = await auth.api.signUpEmail({
    body: { email, name: email, password: PASSWORD },
    returnHeaders: true,
  });
  const cookie = result.headers.get('set-cookie')?.match(/better-auth\.session_token=[^;]+/)?.[0];
  if (!cookie) throw new Error(`Sign-up for ${email} returned no session cookie`);

  return new Headers({ cookie, origin: BASE_URL });
};

const changeEmail = (auth: Auth, headers: Headers, newEmail: string) =>
  auth.api.changeEmail({
    body: { callbackURL: '/settings/profile', newEmail },
    headers,
  });

describe('emailWhitelist', () => {
  beforeEach(() => {
    env.AUTH_ALLOWED_EMAILS = 'allowed.com';
  });

  it('rejects sign-up with an address outside the whitelist', async () => {
    const { auth } = createAuth();

    await expect(signUp(auth, 'someone@other.com')).rejects.toMatchObject({
      body: { code: EMAIL_NOT_ALLOWED_CODE },
    });
  });

  it('rejects changing the email to an address outside the whitelist', async () => {
    const { auth, sendVerificationEmail } = createAuth();
    const headers = await signUp(auth, 'member@allowed.com');
    sendVerificationEmail.mockClear();

    await expect(changeEmail(auth, headers, 'Member@Other.com')).rejects.toMatchObject({
      body: { code: EMAIL_NOT_ALLOWED_CODE },
      statusCode: 403,
    });
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('leaves anonymous change-email requests to the sign-in check', async () => {
    const { auth } = createAuth();

    await expect(
      changeEmail(auth, new Headers({ origin: BASE_URL }), 'someone@other.com'),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('still lets a member move to another whitelisted address', async () => {
    const { auth, sendVerificationEmail } = createAuth();
    const headers = await signUp(auth, 'member@allowed.com');
    sendVerificationEmail.mockClear();

    await expect(changeEmail(auth, headers, 'new@allowed.com')).resolves.toEqual({ status: true });
    expect(sendVerificationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ email: 'new@allowed.com' }) }),
      undefined,
    );
  });

  it('does not apply a pending email change once the new address is no longer allowed', async () => {
    env.AUTH_ALLOWED_EMAILS = 'allowed.com,other.com';
    const { auth, db, sendVerificationEmail } = createAuth();
    const headers = await signUp(auth, 'member@allowed.com');
    sendVerificationEmail.mockClear();
    await changeEmail(auth, headers, 'member@other.com');
    const token = new URL(sendVerificationEmail.mock.lastCall![0].url).searchParams.get('token')!;

    env.AUTH_ALLOWED_EMAILS = 'allowed.com';

    await expect(auth.api.verifyEmail({ headers, query: { token } })).rejects.toMatchObject({
      body: { code: EMAIL_NOT_ALLOWED_CODE },
    });
    expect(db.user.map((user) => user.email)).toEqual(['member@allowed.com']);
  });

  it('keeps ordinary profile updates working for accounts that predate the whitelist', async () => {
    env.AUTH_ALLOWED_EMAILS = undefined;
    const { auth, db } = createAuth();
    const headers = await signUp(auth, 'legacy@other.com');

    env.AUTH_ALLOWED_EMAILS = 'allowed.com';

    await expect(auth.api.updateUser({ body: { name: 'Legacy' }, headers })).resolves.toEqual({
      status: true,
    });
    expect(db.user[0]).toMatchObject({ email: 'legacy@other.com', name: 'Legacy' });
  });
});
