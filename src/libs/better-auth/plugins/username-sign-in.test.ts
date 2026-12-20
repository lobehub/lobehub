// @vitest-environment node
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { magicLink } from 'better-auth/plugins';
import { describe, expect, it, vi } from 'vitest';

import { usernameSignIn } from './username-sign-in';

const BASE_URL = 'http://localhost:3000';
const PASSWORD = 'password-123456';
const EMAIL = 'owner@example.com';
const USERNAME = 'owner_name';

/**
 * A real Better Auth instance with the sign-in features that accept an email (password,
 * magic link, password reset, verification email), so the test exercises Better Auth's own
 * request validation and lookups instead of asserting hook wiring.
 */
const createAuth = async () => {
  const db: Record<string, any[]> = { account: [], session: [], user: [], verification: [] };
  const sendMagicLink = vi.fn(async (_data: { email: string; url: string }) => {});
  const sendResetPassword = vi.fn(async (_data: { user: { email: string } }) => {});
  const sendVerificationEmail = vi.fn(async (_data: { user: { email: string } }) => {});
  const auth = betterAuth({
    baseURL: BASE_URL,
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true, sendResetPassword },
    emailVerification: { sendVerificationEmail },
    plugins: [usernameSignIn(), magicLink({ sendMagicLink })],
    secret: 'test-secret-test-secret-test-secret',
    user: { additionalFields: { username: { required: false, type: 'string' } } },
  });

  await auth.api.signUpEmail({
    body: { email: EMAIL, name: 'Owner', password: PASSWORD, username: USERNAME },
  });

  return { auth, sendMagicLink, sendResetPassword, sendVerificationEmail };
};

const post = (auth: Awaited<ReturnType<typeof createAuth>>['auth'], path: string, body: object) =>
  auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'origin': BASE_URL },
      method: 'POST',
    }),
  );

describe('usernameSignIn', () => {
  it('signs in with a username and password', async () => {
    const { auth } = await createAuth();

    const response = await post(auth, '/sign-in/email', { email: USERNAME, password: PASSWORD });

    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('better-auth.session_token=');
  });

  it('trims the username before resolving it', async () => {
    const { auth } = await createAuth();

    const response = await post(auth, '/sign-in/email', {
      email: ` ${USERNAME} `,
      password: PASSWORD,
    });

    expect(response.status).toBe(200);
  });

  it('rejects a wrong password for a username like it does for an email', async () => {
    const { auth } = await createAuth();

    const response = await post(auth, '/sign-in/email', { email: USERNAME, password: 'wrong-pw' });

    expect(response.status).toBe(401);
  });

  it('still signs in with an email address', async () => {
    const { auth } = await createAuth();

    const response = await post(auth, '/sign-in/email', { email: EMAIL, password: PASSWORD });

    expect(response.status).toBe(200);
  });

  it('leaves an unknown username for Better Auth to reject', async () => {
    const { auth } = await createAuth();

    const response = await post(auth, '/sign-in/email', { email: 'nobody', password: PASSWORD });

    expect(response.status).toBe(400);
  });

  it("sends the magic link to the username's email", async () => {
    const { auth, sendMagicLink } = await createAuth();

    const response = await post(auth, '/sign-in/magic-link', { email: USERNAME });

    expect(response.status).toBe(200);
    expect(sendMagicLink).toHaveBeenCalledWith(
      expect.objectContaining({ email: EMAIL }),
      expect.anything(),
    );
  });

  it("sends the password reset to the username's email", async () => {
    const { auth, sendResetPassword } = await createAuth();

    const response = await post(auth, '/request-password-reset', {
      email: USERNAME,
      redirectTo: '/reset-password',
    });

    expect(response.status).toBe(200);
    await vi.waitFor(() =>
      expect(sendResetPassword).toHaveBeenCalledWith(
        expect.objectContaining({ user: expect.objectContaining({ email: EMAIL }) }),
        expect.anything(),
      ),
    );
  });

  it("sends the verification email to the username's email", async () => {
    const { auth, sendVerificationEmail } = await createAuth();

    const response = await post(auth, '/send-verification-email', { email: USERNAME });

    expect(response.status).toBe(200);
    await vi.waitFor(() =>
      expect(sendVerificationEmail).toHaveBeenCalledWith(
        expect.objectContaining({ user: expect.objectContaining({ email: EMAIL }) }),
        expect.anything(),
      ),
    );
  });
});
