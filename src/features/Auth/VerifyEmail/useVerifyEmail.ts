import { toast } from '@lobehub/ui';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAuthServerConfigStore } from '@/features/AuthShell/AuthServerConfigProvider';
import { emailOtp, sendVerificationEmail } from '@/libs/better-auth/auth-client';
import { resolveSignInRedirect, toAbsoluteAuthCallbackUrl } from '@/utils/onboardingRedirect';

import { translateAuthError } from '../utils/translateAuthError';

export const VERIFICATION_CODE_LENGTH = 6;
/** Seconds between two emails; also counted from arriving here, right after the first one. */
export const RESEND_COOLDOWN = 60;

interface UseVerifyEmailParams {
  callbackUrl: string;
  email: string | null;
}

const useCooldown = (seconds: number) => {
  const [remaining, setRemaining] = useState(seconds);
  const running = remaining > 0;

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setRemaining((value) => Math.max(0, value - 1)), 1000);
    return () => clearInterval(timer);
  }, [running]);

  return { remaining, restart: () => setRemaining(seconds) };
};

export const useVerifyEmail = ({ email, callbackUrl }: UseVerifyEmailParams) => {
  const { t } = useTranslation(['auth', 'authError']);
  const appOrigin = useAuthServerConfigStore((s) => s.serverConfig.appOrigin);
  const [resending, setResending] = useState(false);
  /** Shown right under the Resend button instead of a toast */
  const [resendError, setResendError] = useState('');
  const { remaining: resendCooldown, restart: restartCooldown } = useCooldown(
    email ? RESEND_COOLDOWN : 0,
  );

  const [code, setCode] = useState('');
  /** Shown right under the code field */
  const [codeError, setCodeError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const verifyingRef = useRef(false);

  const handleVerifyCode = async (value: string) => {
    if (!email || verifyingRef.current || value.length < VERIFICATION_CODE_LENGTH) return;

    verifyingRef.current = true;
    setVerifying(true);
    setCodeError('');
    let verified = false;
    try {
      const { error } = await emailOtp.verifyEmail({ email, otp: value });
      if (error) {
        setCode('');
        setCodeError(translateAuthError(error, t) || t('betterAuth.verifyEmail.code.failed'));
        return;
      }
      verified = true;
      // The server signed this window in. The target lives outside this auth SPA: full page load.
      window.location.href = resolveSignInRedirect(callbackUrl, appOrigin);
    } catch (error) {
      console.error('Error verifying the email code:', error);
      setCodeError(t('betterAuth.errors.requestFailed'));
    } finally {
      verifyingRef.current = false;
      // Keep the field locked while the next page loads.
      if (!verified) setVerifying(false);
    }
  };

  const handleCodeChange = (value: string) => {
    setCode(value);
    if (value) setCodeError('');
    void handleVerifyCode(value);
  };

  const handleResendEmail = async () => {
    if (!email) {
      setResendError(t('betterAuth.verifyEmail.resend.missingEmail'));
      return;
    }

    setResending(true);
    setResendError('');
    try {
      const result = await sendVerificationEmail({
        callbackURL: toAbsoluteAuthCallbackUrl(callbackUrl, window.location.origin),
        email,
      });
      if (result.error) {
        console.error('Error resending verification email:', result.error);
        setResendError(
          translateAuthError(result.error, t) || t('betterAuth.verifyEmail.resend.failed'),
        );
        return;
      }
      // Only the latest code works.
      setCode('');
      setCodeError('');
      restartCooldown();
      toast.success(t('betterAuth.verifyEmail.resend.success'));
    } catch (error) {
      console.error('Error resending verification email:', error);
      setResendError(t('betterAuth.verifyEmail.resend.failed'));
    } finally {
      setResending(false);
    }
  };

  return {
    code,
    codeError,
    handleCodeChange,
    handleResendEmail,
    resendCooldown,
    resendError,
    resending,
    verifying,
  };
};
