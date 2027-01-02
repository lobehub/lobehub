import { toast } from '@lobehub/ui';
import { useForm } from '@lobehub/ui/form';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';

import { useAuthAgreement } from '@/features/AuthShell/AuthAgreement';
import { useAuthServerConfigStore } from '@/features/AuthShell/AuthServerConfigProvider';
import { trackLoginOrSignupClicked } from '@/features/User/UserLoginOrSignup/trackLoginOrSignupClicked';
import { getSession, requestPasswordReset, signIn } from '@/libs/better-auth/auth-client';
import type { CheckUserResponseData } from '@/server/routeHandlers/api/auth/check-user/route';
import type { ResolveUsernameResponseData } from '@/server/routeHandlers/api/auth/resolve-username/route';
import { buildOnboardingRedirectUrl, toAbsoluteAuthCallbackUrl } from '@/utils/onboardingRedirect';

import { translateAuthError } from '../utils/translateAuthError';
import { EMAIL_REGEX, USERNAME_REGEX } from './SignInEmailStep';
import { PASSKEY_PROVIDER, usePasskeySignIn } from './usePasskeySignIn';
import { useSocialSignIn } from './useSocialSignIn';

// Better Auth returns FORBIDDEN for several sign-in rejections (banned user,
// access denied). Only the dedicated EMAIL_NOT_VERIFIED code means the account
// is valid but needs to verify its address, so only that one goes to
// /verify-email; every other 403 stays on the password field as an error.
const isEmailNotVerifiedError = (error?: unknown) =>
  (error as { code?: string } | null | undefined)?.code === 'EMAIL_NOT_VERIFIED';

type Step = 'email' | 'password' | 'emailSent' | 'passkeyUpgrade';

type SentEmailType = 'magicLink' | 'resetPassword';

interface SentEmailInfo {
  email: string;
  type: SentEmailType;
}

interface SignInFormValues {
  email: string;
  password: string;
}

interface IdentifierLookupResult {
  exists: boolean;
  hasPassword?: boolean;
  /** Email or username, submitted as-is: the auth server resolves usernames itself */
  identifier: string;
  identifierType: 'email' | 'username';
}

export const useSignIn = () => {
  const { t } = useTranslation(['auth', 'authError']);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const sessionExpired = searchParams.get('reason') === 'sessionExpired';
  const enableMagicLink = useAuthServerConfigStore((s) => s.serverConfig.enableMagicLink || false);
  const disableEmailPassword = useAuthServerConfigStore(
    (s) => s.serverConfig.disableEmailPassword || false,
  );
  const appOrigin = useAuthServerConfigStore((s) => s.serverConfig.appOrigin);
  const { agreementChecked, continueWithAgreement, setAgreementChecked } = useAuthAgreement();
  const form = useForm<SignInFormValues>({
    initialValues: { email: '', password: '' },
    onSubmit: (values) => {
      if (step === 'password') {
        void handleSignIn(values);
        return;
      }
      continueWithAgreement(() => {
        void handleCheckUser(values);
      });
    },
  });
  const [loading, setLoading] = useState(false);
  // Locks the email-dispatch actions (magic link / password reset / resend) so a
  // slow network can't be double-clicked into multiple emails.
  const [sending, setSending] = useState(false);
  /**
   * Failure of an email-dispatch action (sign-in link, password reset, resend). Shown next
   * to the link or button that triggered it rather than as a corner toast.
   */
  const [sendError, setSendError] = useState('');
  const [step, setStep] = useState<Step>('email');
  /**
   * Identifier the user signs in with: an email, or a username that the auth server
   * resolves to the account's email (see the `usernameSignIn` Better Auth plugin).
   */
  const [email, setEmail] = useState('');
  const [sentInfo, setSentInfo] = useState<SentEmailInfo | null>(null);
  const [isSocialOnly, setIsSocialOnly] = useState(false);
  const {
    handleSocialSignIn,
    lastAuthProvider,
    oAuthSSOProviders,
    rememberAuthProvider,
    serverConfigInit,
    socialErrorProvider,
    socialLoading,
  } = useSocialSignIn();
  const passkeySignIn = usePasskeySignIn({
    onLegacySignIn: () => setStep('passkeyUpgrade'),
    onSignedIn: () => rememberAuthProvider(PASSKEY_PROVIDER),
  });

  useEffect(() => {
    const emailParam = searchParams.get('email');
    if (emailParam) form.setValue('email', emailParam);
  }, [searchParams, form]);

  // A plain visit to the sign-in page (a bookmark, an installed app, a redirect from another host)
  // says nothing about the session, so a signed-in visitor goes on to the app. A visit that carries
  // `callbackUrl` or `reason` was sent here by a page that found no session: following it back on
  // the word of this check could bounce between the two forever.
  const isPlainVisit = !searchParams.get('callbackUrl') && !searchParams.get('reason');
  useEffect(() => {
    if (!isPlainVisit) return;
    let cancelled = false;
    void getSession()
      .then(({ data }) => {
        // the app lives outside this auth SPA: full page load required
        if (!cancelled && data?.user) window.location.replace('/');
      })
      // The form is already on screen and stays usable without the answer.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isPlainVisit]);

  // On the email step the failure belongs to the email field; on the "check your inbox"
  // screen it belongs to the Resend button.
  const reportSendError = (message: string) => {
    if (step === 'email') form.setErrors({ email: message });
    else setSendError(message);
  };

  const handleSendMagicLink = async (targetEmail?: string): Promise<boolean> => {
    if (sending) return false;
    try {
      const emailValue =
        targetEmail ||
        (await form
          .validate(['email'])
          .then(({ valid }) => (valid ? form.getValue('email') : null)));
      if (!emailValue) return false;

      setSending(true);
      setSendError('');
      const callbackUrl = searchParams.get('callbackUrl') || '/';
      const authOrigin = window.location.origin;
      const { error } = await signIn.magicLink({
        callbackURL: toAbsoluteAuthCallbackUrl(callbackUrl, authOrigin),
        email: emailValue,
        // First-time magic-link users are signups — land them on onboarding first
        newUserCallbackURL: toAbsoluteAuthCallbackUrl(
          buildOnboardingRedirectUrl(callbackUrl, appOrigin),
          authOrigin,
        ),
      });
      if (error) {
        console.error('Magic link error:', error);
        reportSendError(translateAuthError(error, t) || t('betterAuth.signin.magicLinkFailed'));
        return false;
      }
      // Success is a forward step, not a fleeting toast: land on a persistent
      // "check your inbox" screen (ux Act §3.5).
      setSentInfo({ email: emailValue, type: 'magicLink' });
      setStep('emailSent');
      return true;
    } catch (error) {
      console.error('Magic link error:', error);
      reportSendError(t('betterAuth.signin.magicLinkFailed'));
      return false;
    } finally {
      setSending(false);
    }
  };

  const lookupIdentifier = async (identifier: string): Promise<IdentifierLookupResult | null> => {
    const trimmedIdentifier = identifier.trim();
    if (!trimmedIdentifier) return null;

    if (EMAIL_REGEX.test(trimmedIdentifier)) {
      const email = trimmedIdentifier.toLowerCase();
      const response = await fetch('/api/auth/check-user', {
        body: JSON.stringify({ email }),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      });
      const data: CheckUserResponseData = await response.json();
      return { ...data, identifier: email, identifierType: 'email' };
    }

    if (!USERNAME_REGEX.test(trimmedIdentifier)) {
      form.setErrors({ email: t('betterAuth.errors.emailInvalid') });
      return null;
    }

    const response = await fetch('/api/auth/resolve-username', {
      body: JSON.stringify({ username: trimmedIdentifier }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    const data: ResolveUsernameResponseData = await response.json();
    return {
      exists: response.ok && data.exists,
      hasPassword: data.hasPassword,
      identifier: trimmedIdentifier,
      identifierType: 'username',
    };
  };

  const handleCheckUser = async (values: Pick<SignInFormValues, 'email'>) => {
    setLoading(true);
    await trackLoginOrSignupClicked({ spm: 'signin.email_step.submit' });

    try {
      const result = await lookupIdentifier(values.email);
      if (!result) return;

      const { identifier, identifierType } = result;

      if (!result.exists) {
        if (identifierType === 'username') {
          form.setErrors({ email: t('betterAuth.errors.usernameNotFound') });
          return;
        }
        const callbackUrl = searchParams.get('callbackUrl') || '/';
        const signupParams = new URLSearchParams();
        signupParams.set('email', identifier);
        signupParams.set('callbackUrl', callbackUrl);
        const utmSource = searchParams.get('utm_source');
        if (utmSource) signupParams.set('utm_source', utmSource);
        const referral = searchParams.get('referral');
        if (referral) signupParams.set('referral', referral);
        navigate(`/signup?${signupParams.toString()}`);
        return;
      }

      setEmail(identifier);
      if (result.hasPassword) {
        setStep('password');
        return;
      }

      if (enableMagicLink) {
        await handleSendMagicLink(identifier);
        return;
      }

      // User has no password and magic link is disabled, they can only sign in via social
      setIsSocialOnly(true);
    } catch (error) {
      console.error('Error checking user:', error);
      form.setErrors({ email: t('betterAuth.errors.requestFailed') });
    } finally {
      setLoading(false);
    }
  };

  const handleSignIn = async (values: Pick<SignInFormValues, 'password'>) => {
    setLoading(true);
    await trackLoginOrSignupClicked({ spm: 'signin.password_step.submit' });

    try {
      const callbackUrl = searchParams.get('callbackUrl') || '/';
      // The client loads `callbackURL` itself, after the server has checked the address.
      const result = await signIn.email(
        {
          callbackURL: toAbsoluteAuthCallbackUrl(callbackUrl, window.location.origin),
          email,
          password: values.password,
        },
        {
          onError: (ctx) => {
            console.error('Sign in error:', ctx.error);
            if (isEmailNotVerifiedError(ctx.error)) {
              navigate(
                `/verify-email?email=${encodeURIComponent(email)}&callbackUrl=${encodeURIComponent(callbackUrl)}`,
              );
            }
          },
        },
      );

      if (result.error && !isEmailNotVerifiedError(result.error)) {
        // Wrong password is the most common sign-in failure. Keep the error
        // pinned inline on the field (persistent, with retry context) rather
        // than a toast that vanishes in 3s (ux Read §1.1 / Same-Page Error).
        // Translate by code: the server message is English regardless of the UI locale.
        form.setErrors({
          password: translateAuthError(result.error, t) || t('betterAuth.signin.error'),
        });
      }
    } catch (error) {
      console.error('Sign in error:', error);
      form.setErrors({ password: t('betterAuth.errors.requestFailed') });
    } finally {
      setLoading(false);
    }
  };

  const handleBackToEmail = () => {
    setStep('email');
    setEmail('');
    setIsSocialOnly(false);
    setSendError('');
    // Drop the previous account's password + any inline error. The form
    // instance is shared across steps and defaults to preserve, so without this
    // the next email's password step remounts pre-filled with the stale value.
    form.reset({ ...form.getValues(), password: '' });
  };

  const handleGoToSignup = () => {
    const currentEmail = form.getValue('email');
    const callbackUrl = searchParams.get('callbackUrl') || '/';
    const params = new URLSearchParams();
    if (currentEmail) params.set('email', currentEmail);
    params.set('callbackUrl', callbackUrl);
    const utmSource = searchParams.get('utm_source');
    if (utmSource) params.set('utm_source', utmSource);
    const referral = searchParams.get('referral');
    if (referral) params.set('referral', referral);
    void trackLoginOrSignupClicked({ spm: 'signin.go_to_signup.click' }).finally(() => {
      navigate(`/signup?${params.toString()}`);
    });
  };

  // Fire the password-reset email. Returns true on success. Shared by the
  // "forgot password" entry and the resend action on the sent screen.
  const dispatchPasswordReset = async (targetEmail: string): Promise<boolean> => {
    if (sending) return false;
    setSending(true);
    setSendError('');
    try {
      // The better-auth client resolves with `{ data, error }` instead of
      // throwing, so a failed send would otherwise land on the "email sent" screen.
      const { error } = await requestPasswordReset({
        email: targetEmail,
        redirectTo: toAbsoluteAuthCallbackUrl(
          `/reset-password?email=${encodeURIComponent(targetEmail)}`,
          window.location.origin,
        ),
      });
      if (error) throw error;
      return true;
    } catch (error) {
      console.error('Password reset email error:', error);
      setSendError(
        translateAuthError(error as { code?: string }, t) ||
          t('betterAuth.signin.resetEmailFailed'),
      );
      return false;
    } finally {
      setSending(false);
    }
  };

  const handleForgotPassword = async () => {
    if (!email || sending) return;
    const ok = await dispatchPasswordReset(email);
    if (!ok) return;
    setSentInfo({ email, type: 'resetPassword' });
    setStep('emailSent');
  };

  const handleResendEmail = async () => {
    if (!sentInfo || sending) return;
    const ok =
      sentInfo.type === 'magicLink'
        ? await handleSendMagicLink(sentInfo.email)
        : await dispatchPasswordReset(sentInfo.email);
    if (ok) toast.success(t('betterAuth.signin.emailSent.resent'));
  };

  // "Use a different email" — always drop back to the email entry so the label
  // matches the action (returning to the password step would keep the same email).
  const handleBackFromSent = () => {
    setSentInfo(null);
    handleBackToEmail();
  };

  return {
    agreementChecked,
    continueWithAgreement,
    disableEmailPassword,
    email,
    form,
    handleBackFromSent,
    handleBackToEmail,
    handleCheckUser,
    handleForgotPassword,
    handleGoToSignup,
    handleResendEmail,
    handleSignIn,
    handleSocialSignIn,
    isSocialOnly,
    lastAuthProvider,
    loading,
    oAuthSSOProviders,
    passkeySignIn,
    sendError,
    sending,
    sessionExpired,
    sentInfo,
    serverConfigInit,
    setAgreementChecked,
    socialErrorProvider,
    socialLoading,
    step,
  };
};
