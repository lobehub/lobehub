import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RESEND_COOLDOWN, useVerifyEmail } from './useVerifyEmail';

const mockSendVerificationEmail = vi.hoisted(() => vi.fn());
const mockVerifyEmail = vi.hoisted(() => vi.fn());

vi.mock('@/libs/better-auth/auth-client', () => ({
  emailOtp: { verifyEmail: mockVerifyEmail },
  sendVerificationEmail: mockSendVerificationEmail,
}));

vi.mock('@/features/AuthShell/AuthServerConfigProvider', () => ({
  useAuthServerConfigStore: (selector: (s: any) => any) =>
    selector({ serverConfig: { appOrigin: 'https://app.example.com' } }),
}));

const mockToastError = vi.hoisted(() => vi.fn());

vi.mock('@lobehub/ui', () => ({
  toast: { error: mockToastError, success: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

describe('useVerifyEmail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSendVerificationEmail.mockResolvedValue({ error: null });
  });

  it('should bind the verification callback to the current auth origin', async () => {
    const { result } = renderHook(() =>
      useVerifyEmail({ callbackUrl: '/onboarding', email: 'user@example.com' }),
    );

    await act(async () => {
      await result.current.handleResendEmail();
    });

    expect(mockSendVerificationEmail).toHaveBeenCalledWith({
      callbackURL: `${window.location.origin}/onboarding`,
      email: 'user@example.com',
    });
  });

  it('should show a failed resend under the button instead of a toast', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockSendVerificationEmail.mockResolvedValue({ error: { message: 'smtp down', status: 500 } });

    const { result } = renderHook(() =>
      useVerifyEmail({ callbackUrl: '/onboarding', email: 'user@example.com' }),
    );

    await act(async () => {
      await result.current.handleResendEmail();
    });

    expect(result.current.resendError).toBe('betterAuth.verifyEmail.resend.failed');
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it('should tell the user how to recover when the email is unknown', async () => {
    const { result } = renderHook(() => useVerifyEmail({ callbackUrl: '/', email: null }));

    await act(async () => {
      await result.current.handleResendEmail();
    });

    expect(result.current.resendError).toBe('betterAuth.verifyEmail.resend.missingEmail');
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });

  describe('verification code', () => {
    const originalLocation = window.location;
    const email = 'user@example.com';

    beforeEach(() => {
      mockVerifyEmail.mockResolvedValue({ error: null });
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
    });

    it('should verify a complete code and continue in the same window', async () => {
      const { result } = renderHook(() => useVerifyEmail({ callbackUrl: '/onboarding', email }));

      await act(async () => result.current.handleCodeChange('12345'));
      expect(mockVerifyEmail).not.toHaveBeenCalled();

      await act(async () => result.current.handleCodeChange('123456'));
      expect(mockVerifyEmail).toHaveBeenCalledWith({ email, otp: '123456' });
      expect(window.location.href).toBe('/onboarding');
      expect(result.current.verifying).toBe(true);
    });

    it('should never leave for another site', async () => {
      const { result } = renderHook(() =>
        useVerifyEmail({ callbackUrl: 'https://evil.com/x', email }),
      );

      await act(async () => result.current.handleCodeChange('123456'));

      expect(window.location.href).toBe('/');
    });

    it('should explain a wrong code and clear the field for the next try', async () => {
      mockVerifyEmail.mockResolvedValue({ error: { code: 'INVALID_OTP' } });
      const { result } = renderHook(() => useVerifyEmail({ callbackUrl: '/onboarding', email }));

      await act(async () => result.current.handleCodeChange('000000'));

      expect(result.current.codeError).toBe('betterAuth.verifyEmail.code.failed');
      expect(result.current.code).toBe('');
      expect(result.current.verifying).toBe(false);
      expect(window.location.href).toBe('');
    });
  });

  it('should count down before the email can be sent again', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() =>
        useVerifyEmail({ callbackUrl: '/onboarding', email: 'user@example.com' }),
      );
      expect(result.current.resendCooldown).toBe(RESEND_COOLDOWN);

      act(() => void vi.advanceTimersByTime(RESEND_COOLDOWN * 1000));
      expect(result.current.resendCooldown).toBe(0);

      await act(async () => {
        await result.current.handleResendEmail();
      });
      expect(result.current.resendCooldown).toBe(RESEND_COOLDOWN);
    } finally {
      vi.useRealTimers();
    }
  });
});
