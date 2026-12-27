/**
 * @vitest-environment node
 *
 * Node keeps the `cookie` header on a constructed Request; the browser-like default strips it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createExistingUserSignUpNotifier,
  EXISTING_USER_SIGN_UP_NOTICE_WINDOW_SECONDS,
} from './existing-user-sign-up';

const mocks = vi.hoisted(() => ({ sendMail: vi.fn() }));

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://example.com' } }));

vi.mock('@/server/services/email', () => ({
  EmailService: vi.fn(function () {
    return { sendMail: mocks.sendMail };
  }),
}));

const createUser = (overrides: Partial<{ emailVerified: boolean }> = {}) =>
  ({
    createdAt: new Date(),
    email: 'owner@example.com',
    emailVerified: true,
    id: 'user_1',
    name: 'Owner',
    updatedAt: new Date(),
    ...overrides,
  }) as any;

const signUpRequest = (headers: Record<string, string> = {}) =>
  new Request('https://example.com/api/auth/sign-up/email', { headers, method: 'POST' });

/** In-memory stand-in for Better Auth's Redis-backed secondary storage. */
const createStorage = () => {
  const counters = new Map<string, number>();
  return {
    delete: vi.fn(),
    get: vi.fn(),
    getAndDelete: vi.fn(),
    increment: vi.fn(async (key: string) => {
      const value = (counters.get(key) ?? 0) + 1;
      counters.set(key, value);
      return value;
    }),
    set: vi.fn(),
  };
};

describe('createExistingUserSignUpNotifier', () => {
  beforeEach(() => {
    mocks.sendMail.mockReset();
  });

  it('emails the owner a sign-in link when their email is used to sign up again', async () => {
    await createExistingUserSignUpNotifier()({ user: createUser() }, signUpRequest());

    expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    const mail = mocks.sendMail.mock.calls[0][0];
    expect(mail.to).toBe('owner@example.com');
    expect(mail.subject).toBe('This Email Is Already Registered - LobeHub');
    expect(mail.html).toContain('href="https://example.com/signin?email=owner%40example.com"');
    expect(mail.text).toContain('Forgot password');
    expect(mail.text).not.toContain('Resend');
  });

  it('tells an unverified owner how to get a new verification email', async () => {
    await createExistingUserSignUpNotifier()(
      { user: createUser({ emailVerified: false }) },
      signUpRequest(),
    );

    expect(mocks.sendMail.mock.calls[0][0].text).toContain('choose "Resend"');
  });

  it.each([
    ['the locale cookie', { cookie: 'foo=bar; LOBE_LOCALE=zh-CN' }],
    ['the browser language', { 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' }],
    ['the highest-weighted browser language', { 'accept-language': 'en;q=0.5, zh-TW;q=0.9' }],
  ])('writes the email in Chinese from %s', async (_, headers) => {
    await createExistingUserSignUpNotifier()({ user: createUser() }, signUpRequest(headers));

    const mail = mocks.sendMail.mock.calls[0][0];
    expect(mail.subject).toBe('这个邮箱已注册 LobeHub');
    expect(mail.html).toContain('<html lang="zh-CN">');
    expect(mail.text).toContain('忘记密码');
  });

  it.each([
    [
      'an English UI cookie over a Chinese browser',
      { 'accept-language': 'zh-CN', 'cookie': 'LOBE_LOCALE=en-US' },
    ],
    ['another top browser language', { 'accept-language': 'fr-FR,zh-CN;q=0.8' }],
  ])('writes the email in English for %s', async (_, headers) => {
    await createExistingUserSignUpNotifier()({ user: createUser() }, signUpRequest(headers));

    expect(mocks.sendMail.mock.calls[0][0].subject).toBe(
      'This Email Is Already Registered - LobeHub',
    );
  });

  it('sends at most one notice per account within the throttle window', async () => {
    const storage = createStorage();
    const notify = createExistingUserSignUpNotifier(storage);

    await notify({ user: createUser() }, signUpRequest());
    await notify({ user: createUser() }, signUpRequest());

    expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    expect(storage.increment).toHaveBeenCalledWith(
      'existing-user-sign-up-notice:user_1',
      EXISTING_USER_SIGN_UP_NOTICE_WINDOW_SECONDS,
    );
  });

  it('sends one notice for a burst of concurrent attempts', async () => {
    const notify = createExistingUserSignUpNotifier(createStorage());

    await Promise.all(
      Array.from({ length: 5 }, () => notify({ user: createUser() }, signUpRequest())),
    );

    expect(mocks.sendMail).toHaveBeenCalledTimes(1);
  });

  it('never fails the sign-up response when the email cannot be sent', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.sendMail.mockRejectedValueOnce(new Error('SMTP down'));

    await expect(
      createExistingUserSignUpNotifier()({ user: createUser() }, signUpRequest()),
    ).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
