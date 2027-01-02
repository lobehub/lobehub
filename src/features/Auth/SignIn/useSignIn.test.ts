import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSignIn } from './useSignIn';

const mockNavigate = vi.hoisted(() => vi.fn());
const mockSearchParamsGet = vi.hoisted(() => vi.fn().mockReturnValue(null));
const mockMessageError = vi.hoisted(() => vi.fn());
const mockMessageSuccess = vi.hoisted(() => vi.fn());
const mockSignInSocial = vi.hoisted(() => vi.fn());
const mockSignInEmail = vi.hoisted(() => vi.fn());
const mockSignInMagicLink = vi.hoisted(() => vi.fn());
const mockRequestPasswordReset = vi.hoisted(() => vi.fn());
const mockBusinessSignin = vi.hoisted(() => ({
  getAdditionalData: vi.fn(async () => ({})),
  preSocialSigninCheck: vi.fn(async () => true),
  ssoProviders: [] as string[],
}));
const mockLocalStorage = vi.hoisted(() => {
  const store = new Map<string, string>();

  return {
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    removeItem: (key: string) => store.delete(key),
    setItem: (key: string, value: string) => store.set(key, value),
  };
});

// Resolve `authError:` keys against the real English copy so tests can tell a translated
// error code apart from the raw server message; other keys pass through as in tests/setup.ts.
vi.mock('react-i18next', async (importOriginal) => {
  const { default: authError } = await import('@/locales/default/authError');
  return {
    ...(await importOriginal<object>()),
    useTranslation: () => ({
      i18n: { changeLanguage: vi.fn(), language: 'en-US' },
      t: (key: string, options?: { defaultValue?: string }) => {
        if (key.startsWith('authError:')) {
          const copy = (authError as Record<string, string>)[key.slice('authError:'.length)];
          return copy ?? options?.defaultValue ?? key;
        }
        return typeof options?.defaultValue === 'string' ? options.defaultValue : key;
      },
    }),
  };
});

vi.mock('react-router', () => ({
  useNavigate: () => mockNavigate,
  useSearchParams: () => [{ get: mockSearchParamsGet }],
}));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { error: mockMessageError, success: mockMessageSuccess },
}));

vi.mock('@/libs/better-auth/auth-client', () => ({
  requestPasswordReset: mockRequestPasswordReset,
  signIn: {
    email: mockSignInEmail,
    magicLink: mockSignInMagicLink,
    passkey: vi.fn(),
    social: mockSignInSocial,
  },
  passkey: { addPasskey: vi.fn() },
  signInWithLegacyPasskey: vi.fn(),
}));

vi.mock('@/libs/better-auth/utils/client', () => ({
  isBuiltinProvider: (p: string) => ['google', 'github', 'apple'].includes(p),
  normalizeProviderId: (p: string) => p,
}));

vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  BRANDING_NAME: 'LobeHub',
  ORG_NAME: 'LobeHub',
}));

vi.mock('@/business/client/hooks/useBusinessSignin', () => ({
  useBusinessSignin: () => ({
    getAdditionalData: mockBusinessSignin.getAdditionalData,
    preSocialSigninCheck: mockBusinessSignin.preSocialSigninCheck,
    ssoProviders: mockBusinessSignin.ssoProviders,
  }),
}));

let mockEnableBusinessFeatures = false;
let mockEnableMagicLink = false;
vi.mock('@/features/AuthShell/AuthServerConfigProvider', () => ({
  useAuthServerConfigStore: (selector: (s: any) => any) =>
    selector({
      serverConfig: {
        disableEmailPassword: false,
        enableBusinessFeatures: mockEnableBusinessFeatures,
        enableMagicLink: mockEnableMagicLink,
        oAuthSSOProviders: ['google', 'github'],
      },
      serverConfigInit: true,
    }),
}));

const mockForm = vi.hoisted(() => ({
  getValue: vi.fn(),
  getValues: vi.fn(() => ({ email: 'user@example.com', password: 'stale' })),
  reset: vi.fn(),
  setErrors: vi.fn(),
  setValue: vi.fn(),
  validate: vi.fn(),
}));
vi.mock('@lobehub/ui/form', () => ({
  useForm: () => mockForm,
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);
vi.stubGlobal('localStorage', mockLocalStorage);

const originalLocation = window.location;

describe('useSignIn', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLocalStorage.clear();
    mockSearchParamsGet.mockReturnValue(null);
    mockEnableBusinessFeatures = false;
    mockEnableMagicLink = false;
    mockBusinessSignin.ssoProviders = [];
    mockBusinessSignin.getAdditionalData.mockResolvedValue({});
    mockBusinessSignin.preSocialSigninCheck.mockResolvedValue(true);
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, href: '', origin: originalLocation.origin },
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  describe('initial state', () => {
    it('should return initial values', () => {
      const { result } = renderHook(() => useSignIn());

      expect(result.current.step).toBe('email');
      expect(result.current.email).toBe('');
      expect(result.current.loading).toBe(false);
      expect(result.current.socialLoading).toBeNull();
      expect(result.current.isSocialOnly).toBe(false);
      expect(result.current.disableEmailPassword).toBe(false);
    });
  });

  describe('handleCheckUser', () => {
    it('should redirect to signup when user does not exist', async () => {
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: false }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'new@example.com' });
      });

      expect(mockNavigate).toHaveBeenCalledWith(
        expect.stringContaining('/signup?email=new%40example.com'),
      );
    });

    it('should show requestFailed instead of redirecting to signup when check-user returns non-OK', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ error: 'Too many requests', exists: false }),
        ok: false,
        status: 429,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'existing@example.com' });
      });

      expect(mockNavigate).not.toHaveBeenCalled();
      expect(mockForm.setErrors).toHaveBeenCalledWith({
        email: 'betterAuth.errors.requestFailed',
      });
      expect(result.current.step).toBe('email');
    });

    it('should ignore duplicate check-user submissions while a request is in flight', async () => {
      let resolveFetch!: (value: unknown) => void;
      mockFetch.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
      );

      const { result } = renderHook(() => useSignIn());

      let firstCall!: Promise<void>;
      let secondCall!: Promise<void>;
      act(() => {
        firstCall = result.current.handleCheckUser({ email: 'user@example.com' });
        secondCall = result.current.handleCheckUser({ email: 'user@example.com' });
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveFetch({ json: async () => ({ exists: true, hasPassword: true }), ok: true });
        await Promise.all([firstCall, secondCall]);
      });

      expect(result.current.step).toBe('password');
    });

    it('should go to password step when user exists with password', async () => {
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      expect(result.current.step).toBe('password');
      expect(result.current.email).toBe('user@example.com');
    });

    it('should look up a username and keep it as the sign-in identifier', async () => {
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: ' myusername ' });
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/auth/resolve-username',
        expect.objectContaining({ body: JSON.stringify({ username: 'myusername' }) }),
      );
      expect(result.current.step).toBe('password');
      expect(result.current.email).toBe('myusername');
    });

    it('should submit the username itself when signing in with a password', async () => {
      mockSignInEmail.mockResolvedValue({ error: null });
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'myusername' });
      });
      await act(async () => {
        await result.current.handleSignIn({ password: 'password123' });
      });

      expect(mockSignInEmail).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'myusername', password: 'password123' }),
        expect.any(Object),
      );
    });

    it('should send a magic link for a passwordless username', async () => {
      mockEnableMagicLink = true;
      mockSignInMagicLink.mockResolvedValue({ error: null });
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: false }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'myusername' });
      });

      expect(mockSignInMagicLink).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'myusername' }),
      );
      expect(result.current.step).toBe('emailSent');
    });

    it('should treat a failed username lookup as not found', async () => {
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ error: 'Internal server error', exists: false }),
        ok: false,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'myusername' });
      });

      expect(mockForm.setErrors).toHaveBeenCalledWith({
        email: expect.stringContaining('usernameNotFound'),
      });
      expect(result.current.step).toBe('email');
    });

    it('should show error for unregistered username', async () => {
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: false }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'unknownuser' });
      });

      // Pinned under the email field with a next step, not a corner toast
      expect(mockForm.setErrors).toHaveBeenCalledWith({
        email: expect.stringContaining('usernameNotFound'),
      });
      expect(mockMessageError).not.toHaveBeenCalled();
      expect(result.current.step).toBe('email');
    });

    it('should show error for invalid identifier', async () => {
      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'invalid email!@#' });
      });

      expect(mockForm.setErrors).toHaveBeenCalledWith({
        email: expect.stringContaining('emailInvalid'),
      });
      expect(mockMessageError).not.toHaveBeenCalled();
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  describe('handleSignIn', () => {
    // The auth client goes to `callbackURL` by itself once the server has accepted the address.
    const visited: string[] = [];
    const signInAsClient = async (data: any, opts: any) => {
      window.location.href = data.callbackURL;
      opts.onSuccess?.({ data: { redirect: true, url: data.callbackURL } });
      return { error: null };
    };

    beforeEach(() => {
      visited.length = 0;
      Object.defineProperty(window.location, 'href', {
        configurable: true,
        get: () => visited.at(-1) ?? '',
        set: (url: string) => visited.push(url),
      });
    });

    it('should call signIn.email and redirect on success', async () => {
      mockSignInEmail.mockImplementation(signInAsClient);

      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      // Set email first via handleCheckUser
      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      await act(async () => {
        await result.current.handleSignIn({ password: 'password123' });
      });

      expect(mockSignInEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          callbackURL: `${originalLocation.origin}/`,
          email: 'user@example.com',
          password: 'password123',
        }),
        expect.any(Object),
      );
      // Once: an address may answer an authorization, and the second visit would spoil the first.
      expect(visited).toEqual([`${originalLocation.origin}/`]);
    });

    it.each(['/marketplace/mcp/github?install=1', '/agent/inbox?model=gpt-5&provider=openai'])(
      'should land on the website deep link %s with its query after password sign-in',
      async (deepLink) => {
        // The proxy hands sign-in an absolute callbackUrl carrying the original query.
        const callbackUrl = `${originalLocation.origin}${deepLink}`;
        mockSearchParamsGet.mockImplementation((key: string) =>
          key === 'callbackUrl' ? callbackUrl : null,
        );
        mockSignInEmail.mockImplementation(signInAsClient);
        mockFetch.mockResolvedValueOnce({
          json: async () => ({ exists: true, hasPassword: true }),
          ok: true,
        });

        const { result } = renderHook(() => useSignIn());

        await act(async () => {
          await result.current.handleCheckUser({ email: 'user@example.com' });
        });
        await act(async () => {
          await result.current.handleSignIn({ password: 'password123' });
        });

        expect(mockSignInEmail).toHaveBeenCalledWith(
          expect.objectContaining({ callbackURL: callbackUrl }),
          expect.any(Object),
        );
        expect(visited).toEqual([callbackUrl]);
      },
    );

    it.each(['javascript:alert(1)', 'https://evil.com', '//evil.com'])(
      'should stay when the server refuses the hostile callbackUrl %s',
      async (hostileUrl) => {
        mockSearchParamsGet.mockImplementation((key: string) =>
          key === 'callbackUrl' ? hostileUrl : null,
        );
        mockSignInEmail.mockResolvedValue({
          error: { code: 'INVALID_CALLBACK_URL', message: 'Invalid callbackURL', status: 403 },
        });
        mockFetch.mockResolvedValueOnce({
          json: async () => ({ exists: true, hasPassword: true }),
          ok: true,
        });

        const { result } = renderHook(() => useSignIn());

        await act(async () => {
          await result.current.handleCheckUser({ email: 'user@example.com' });
        });

        await act(async () => {
          await result.current.handleSignIn({ password: 'password123' });
        });

        expect(visited).toEqual([]);
        expect(mockForm.setErrors).toHaveBeenCalled();
      },
    );

    it('should translate a wrong password by error code instead of the English server message', async () => {
      mockSignInEmail.mockResolvedValue({
        error: {
          code: 'INVALID_EMAIL_OR_PASSWORD',
          message: 'Invalid email or password',
          status: 401,
        },
      });

      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      await act(async () => {
        await result.current.handleSignIn({ password: 'wrong' });
      });

      // Error is pinned inline on the password field, not shown as a toast
      const { password } = mockForm.setErrors.mock.calls[0][0];
      expect(password).toBe('Incorrect email or password');
      expect(mockMessageError).not.toHaveBeenCalled();
    });

    it('should fall back to generic copy when the error code has no translation', async () => {
      mockSignInEmail.mockResolvedValue({
        error: { code: 'SOME_NEW_CODE', message: 'Some English server message', status: 400 },
      });

      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      await act(async () => {
        await result.current.handleSignIn({ password: 'wrong' });
      });

      expect(mockForm.setErrors).toHaveBeenCalledWith({ password: 'betterAuth.signin.error' });
    });

    it('should redirect to verify-email when the email is not verified', async () => {
      mockSignInEmail.mockImplementation(async (_data: any, opts: any) => {
        opts.onError({ error: { code: 'EMAIL_NOT_VERIFIED', status: 403 } });
        return {
          error: { code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified', status: 403 },
        };
      });

      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      await act(async () => {
        await result.current.handleSignIn({ password: 'password' });
      });

      expect(mockNavigate).toHaveBeenCalledWith(
        expect.stringContaining('/verify-email?email=user%40example.com'),
      );
      expect(mockForm.setErrors).not.toHaveBeenCalled();
    });

    it('should surface a non-verification 403 inline instead of redirecting', async () => {
      mockSignInEmail.mockImplementation(async (_data: any, opts: any) => {
        opts.onError({ error: { code: 'BANNED_USER', status: 403 } });
        return { error: { code: 'BANNED_USER', message: 'You have been banned', status: 403 } };
      });

      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      await act(async () => {
        await result.current.handleSignIn({ password: 'password' });
      });

      expect(mockNavigate).not.toHaveBeenCalled();
      const { password } = mockForm.setErrors.mock.calls[0][0];
      expect(password).toBe(
        'This account has been banned. Contact support if you think this is a mistake',
      );
    });
  });

  describe('handleSocialSignIn', () => {
    it('should bind relative OAuth callbacks to the current auth origin', async () => {
      const authOrigin = 'https://auth.example.com';
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...originalLocation, href: `${authOrigin}/signin`, origin: authOrigin },
        writable: true,
      });
      mockSearchParamsGet.mockImplementation((key: string) =>
        key === 'callbackUrl' ? '/workspace?tab=members' : null,
      );
      mockSignInSocial.mockResolvedValue({ url: 'https://google.com/auth' });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleSocialSignIn('google');
      });

      expect(mockSignInSocial).toHaveBeenCalledWith(
        expect.objectContaining({
          callbackURL: `${authOrigin}/workspace?tab=members`,
          newUserCallbackURL: `${authOrigin}/onboarding?callbackUrl=%2Fworkspace%3Ftab%3Dmembers`,
        }),
      );
    });

    it('should call signIn.social for builtin providers', async () => {
      mockSignInSocial.mockResolvedValue({ url: 'https://google.com/auth' });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleSocialSignIn('google');
      });

      expect(mockSignInSocial).toHaveBeenCalledWith(
        expect.objectContaining({
          newUserCallbackURL: `${originalLocation.origin}/onboarding`,
          provider: 'google',
        }),
      );
      expect(mockMessageError).not.toHaveBeenCalled();
    });

    it('should call signIn.social for custom providers', async () => {
      mockSignInSocial.mockResolvedValue({ url: 'https://custom.com/auth' });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleSocialSignIn('custom-oidc');
      });

      expect(mockSignInSocial).toHaveBeenCalledWith(
        expect.objectContaining({
          newUserCallbackURL: `${originalLocation.origin}/onboarding`,
          provider: 'custom-oidc',
        }),
      );
    });

    it('should preserve a mobile app callback scheme', async () => {
      const mobileCallbackUrl = 'com.lobehub.app:///auth/callback';
      mockSearchParamsGet.mockImplementation((key: string) =>
        key === 'callbackUrl' ? mobileCallbackUrl : null,
      );
      mockSignInSocial.mockResolvedValue({ url: 'https://google.com/auth' });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleSocialSignIn('google');
      });

      expect(mockSignInSocial).toHaveBeenCalledWith(
        expect.objectContaining({ callbackURL: mobileCallbackUrl }),
      );
    });

    it('should NOT throw when result has error: null (redirect case)', async () => {
      mockSignInSocial.mockResolvedValue({
        error: null,
        redirect: true,
        url: 'https://google.com/auth',
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleSocialSignIn('google');
      });

      // Should not show error toast — this is the critical regression test
      expect(mockMessageError).not.toHaveBeenCalled();
    });

    it('should show error when result has a real error', async () => {
      mockSignInSocial.mockResolvedValue({
        error: { message: 'OAuth failed', status: 500 },
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleSocialSignIn('google');
      });

      // Explained under the provider buttons instead of a toast
      expect(result.current.socialErrorProvider).toBe('google');
      expect(mockMessageError).not.toHaveBeenCalled();
    });

    it('should not retry social sign in when captcha is returned unexpectedly', async () => {
      mockSignInSocial.mockResolvedValue({
        error: { code: 'CAPTCHA_REQUIRED', message: 'Missing CAPTCHA response', status: 400 },
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleSocialSignIn('google');
      });

      expect(mockSignInSocial).toHaveBeenCalledTimes(1);
      expect(result.current.socialErrorProvider).toBe('google');
    });

    it('should save last auth provider to localStorage', async () => {
      mockSignInSocial.mockResolvedValue({ url: 'https://google.com/auth' });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleSocialSignIn('google');
      });

      expect(localStorage.getItem('lobehub:auth:last-provider:v1')).toBe('google');
    });

    it('should stop social sign in when business pre-check rejects', async () => {
      mockEnableBusinessFeatures = true;
      mockBusinessSignin.preSocialSigninCheck.mockResolvedValue(false);

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleSocialSignIn('google');
      });

      expect(mockBusinessSignin.preSocialSigninCheck).toHaveBeenCalled();
      expect(mockSignInSocial).not.toHaveBeenCalled();
    });
  });

  describe('handleBackToEmail', () => {
    it('should reset to email step', async () => {
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      expect(result.current.step).toBe('password');

      act(() => {
        result.current.handleBackToEmail();
      });

      expect(result.current.step).toBe('email');
      expect(result.current.email).toBe('');
      expect(result.current.isSocialOnly).toBe(false);
      // The shared form's password (+ any inline error) must be cleared so the
      // next email doesn't remount pre-filled with the previous account's value.
      expect(mockForm.reset).toHaveBeenCalledWith({ email: 'user@example.com', password: '' });
    });
  });

  describe('handleForgotPassword', () => {
    it('should call requestPasswordReset and land on the email-sent state', async () => {
      mockRequestPasswordReset.mockResolvedValue({ data: { status: true }, error: null });

      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      // Set email first
      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      await act(async () => {
        await result.current.handleForgotPassword();
      });

      expect(mockRequestPasswordReset).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'user@example.com',
          redirectTo: `${originalLocation.origin}/reset-password?email=user%40example.com`,
        }),
      );
      // Success is a persistent landing state, not a fleeting toast
      expect(result.current.step).toBe('emailSent');
      expect(result.current.sentInfo).toEqual(
        expect.objectContaining({ email: 'user@example.com', type: 'resetPassword' }),
      );
    });

    it('should no-op when no email has been resolved yet', async () => {
      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleForgotPassword();
      });

      expect(mockRequestPasswordReset).not.toHaveBeenCalled();
      expect(result.current.step).toBe('email');
    });

    // The better-auth client resolves with `{ data, error }` rather than
    // throwing, so a rejected-promise test alone leaves the failure branch
    // unreachable and a failed send lands on the "email sent" screen.
    it('should show error and stay put when the client resolves with an error', async () => {
      mockRequestPasswordReset.mockResolvedValue({
        data: null,
        error: { message: 'Email provider rejected the request', status: 503 },
      });

      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      await act(async () => {
        await result.current.handleForgotPassword();
      });

      // Shown under the Forgot password link, not as a toast
      expect(result.current.sendError).toContain('resetEmailFailed');
      expect(mockMessageError).not.toHaveBeenCalled();
      expect(result.current.step).toBe('password');
      expect(result.current.sentInfo).toBeNull();
    });

    it('should show error on failure', async () => {
      mockRequestPasswordReset.mockRejectedValue(new Error('fail'));

      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      await act(async () => {
        await result.current.handleForgotPassword();
      });

      expect(result.current.sendError).toContain('resetEmailFailed');
      expect(mockMessageError).not.toHaveBeenCalled();
      expect(result.current.step).toBe('password');
    });
  });

  describe('magic link', () => {
    it('should land on email-sent state when a passwordless user triggers magic link', async () => {
      mockEnableMagicLink = true;
      mockSignInMagicLink.mockResolvedValue({ error: null });
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: false }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      expect(mockSignInMagicLink).toHaveBeenCalledTimes(1);
      expect(mockSignInMagicLink).toHaveBeenCalledWith(
        expect.objectContaining({
          callbackURL: `${originalLocation.origin}/`,
          newUserCallbackURL: `${originalLocation.origin}/onboarding`,
        }),
      );
      expect(result.current.step).toBe('emailSent');
      expect(result.current.sentInfo).toEqual(
        expect.objectContaining({ email: 'user@example.com', type: 'magicLink' }),
      );
    });
  });

  describe('magic link failures', () => {
    it('should pin a failed first send to the email field', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mockEnableMagicLink = true;
      mockSignInMagicLink.mockResolvedValue({ error: { message: 'smtp down', status: 500 } });
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: false }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });

      expect(mockForm.setErrors).toHaveBeenCalledWith({
        email: expect.stringContaining('magicLinkFailed'),
      });
      expect(result.current.step).toBe('email');
      expect(mockMessageError).not.toHaveBeenCalled();
    });

    it('should show a failed resend under the Resend button on the inbox screen', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mockEnableMagicLink = true;
      mockSignInMagicLink.mockResolvedValueOnce({ error: null });
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: false }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });
      expect(result.current.step).toBe('emailSent');

      mockSignInMagicLink.mockResolvedValueOnce({ error: { message: 'smtp down', status: 500 } });
      await act(async () => {
        await result.current.handleResendEmail();
      });

      expect(result.current.sendError).toContain('magicLinkFailed');
      expect(mockMessageError).not.toHaveBeenCalled();
      expect(mockMessageSuccess).not.toHaveBeenCalled();
    });
  });

  describe('handleResendEmail', () => {
    it('should resend the password reset email and confirm', async () => {
      mockRequestPasswordReset.mockResolvedValue({ data: { status: true }, error: null });
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });
      await act(async () => {
        await result.current.handleForgotPassword();
      });

      mockRequestPasswordReset.mockClear();

      await act(async () => {
        await result.current.handleResendEmail();
      });

      expect(mockRequestPasswordReset).toHaveBeenCalledTimes(1);
      expect(mockMessageSuccess).toHaveBeenCalled();
      expect(result.current.step).toBe('emailSent');
    });
  });

  describe('handleBackFromSent', () => {
    it('should return to the email entry (not the password step) after a reset email', async () => {
      mockRequestPasswordReset.mockResolvedValue({ data: { status: true }, error: null });
      mockFetch.mockResolvedValueOnce({
        json: async () => ({ exists: true, hasPassword: true }),
        ok: true,
      });

      const { result } = renderHook(() => useSignIn());

      await act(async () => {
        await result.current.handleCheckUser({ email: 'user@example.com' });
      });
      await act(async () => {
        await result.current.handleForgotPassword();
      });

      expect(result.current.step).toBe('emailSent');

      act(() => {
        result.current.handleBackFromSent();
      });

      // "Use a different email" must land on the email entry so the label
      // matches the action, and reset the shared password field.
      expect(result.current.step).toBe('email');
      expect(result.current.email).toBe('');
      expect(result.current.sentInfo).toBeNull();
      expect(mockForm.reset).toHaveBeenCalledWith({ email: 'user@example.com', password: '' });
    });
  });

  describe('provider sorting', () => {
    it('should sort last used provider first', () => {
      localStorage.setItem('lobehub:auth:last-provider:v1', 'github');

      const { result } = renderHook(() => useSignIn());

      expect(result.current.oAuthSSOProviders[0]).toBe('github');

      localStorage.removeItem('lobehub:auth:last-provider:v1');
    });

    it('should use business SSO providers when business features are enabled by server config', () => {
      mockEnableBusinessFeatures = true;
      mockBusinessSignin.ssoProviders = ['saml'];

      const { result } = renderHook(() => useSignIn());

      expect(result.current.oAuthSSOProviders).toEqual(['saml']);
    });
  });
});
