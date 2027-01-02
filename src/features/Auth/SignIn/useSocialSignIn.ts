import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { useBusinessSignin } from '@/business/client/hooks/useBusinessSignin';
import { useAuthServerConfigStore } from '@/features/AuthShell/AuthServerConfigProvider';
import { trackLoginOrSignupClicked } from '@/features/User/UserLoginOrSignup/trackLoginOrSignupClicked';
import { signIn } from '@/libs/better-auth/auth-client';
import { normalizeProviderId } from '@/libs/better-auth/utils/client';
import { buildOnboardingRedirectUrl, toAbsoluteAuthCallbackUrl } from '@/utils/onboardingRedirect';

const LAST_AUTH_PROVIDER_KEY = 'lobehub:auth:last-provider:v1';

/**
 * Sign in (or sign up, for a first-time account) through an OAuth/SSO provider. Shared by the
 * sign-in page and an app's own sign-up page, so both continue to the same `callbackUrl`.
 */
export const useSocialSignIn = ({ spm = 'signin.social.click' }: { spm?: string } = {}) => {
  const [searchParams] = useSearchParams();
  const enableBusinessFeatures = useAuthServerConfigStore(
    (s) => s.serverConfig.enableBusinessFeatures || false,
  );
  const [socialLoading, setSocialLoading] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  /** Provider whose sign-in just failed; explained under the provider buttons */
  const [socialErrorProvider, setSocialErrorProvider] = useState<string | null>(null);
  // Read after mount, not during render: this page is prerendered, and a stored
  // provider would make the first client render disagree with the document.
  const [lastAuthProvider, setLastAuthProvider] = useState<string | null>(null);
  const serverConfigInit = useAuthServerConfigStore((s) => s.serverConfigInit);
  const oAuthSSOProviders = useAuthServerConfigStore((s) => s.serverConfig.oAuthSSOProviders) || [];
  const { getAdditionalData, preSocialSigninCheck, ssoProviders } = useBusinessSignin();

  useEffect(() => {
    try {
      setLastAuthProvider(localStorage.getItem(LAST_AUTH_PROVIDER_KEY));
    } catch {
      // Private mode and blocked storage both just mean "no last provider".
    }
  }, []);

  const rememberAuthProvider = (provider: string) => {
    try {
      localStorage.setItem(LAST_AUTH_PROVIDER_KEY, provider);
    } catch {
      // Ignore localStorage errors (e.g., quota exceeded, private mode)
    }
  };

  const handleSocialSignIn = async (provider: string) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setSocialLoading(provider);
    setSocialErrorProvider(null);
    const normalizedProvider = normalizeProviderId(provider);
    void trackLoginOrSignupClicked({
      provider: normalizedProvider,
      spm,
    });

    try {
      if (enableBusinessFeatures && !(await preSocialSigninCheck())) {
        return;
      }

      rememberAuthProvider(provider);

      const callbackUrl = searchParams.get('callbackUrl') || '/';
      // First-time OAuth users are signups — land them on onboarding first
      const authOrigin = window.location.origin;
      const callbackURL = toAbsoluteAuthCallbackUrl(callbackUrl, authOrigin);
      const newUserCallbackURL = toAbsoluteAuthCallbackUrl(
        buildOnboardingRedirectUrl(callbackUrl),
        authOrigin,
      );
      const additionalData = await getAdditionalData();
      const result = await signIn.social({
        additionalData,
        callbackURL,
        newUserCallbackURL,
        provider: normalizedProvider,
      });

      if (result && 'error' in result && result.error) throw result.error;
    } catch (error) {
      console.error(`${normalizedProvider} sign in error:`, error);
      setSocialErrorProvider(provider);
    } finally {
      inFlightRef.current = false;
      setSocialLoading(null);
    }
  };

  const resolvedProviders = enableBusinessFeatures ? ssoProviders : oAuthSSOProviders;
  const sortedProviders = lastAuthProvider
    ? [...resolvedProviders].sort((a, b) => {
        if (a === lastAuthProvider) return -1;
        if (b === lastAuthProvider) return 1;
        return 0;
      })
    : resolvedProviders;

  return {
    handleSocialSignIn,
    lastAuthProvider,
    oAuthSSOProviders: sortedProviders,
    rememberAuthProvider,
    serverConfigInit: enableBusinessFeatures ? true : serverConfigInit,
    socialErrorProvider,
    socialLoading,
  };
};
