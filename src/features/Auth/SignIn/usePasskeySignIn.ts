// Not the package root: it also loads `file-type`, which breaks the prerender build of apps/auth.
import { sleep } from '@lobechat/utils/sleep';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { useAuthServerConfigStore } from '@/features/AuthShell/AuthServerConfigProvider';
import { trackLoginOrSignupClicked } from '@/features/User/UserLoginOrSignup/trackLoginOrSignupClicked';
import { passkey, signIn, signInWithLegacyPasskey } from '@/libs/better-auth/auth-client';
import {
  getDefaultPasskeyName,
  isPasskeyPromptEnded,
  isPasskeySupported,
  PASSKEY_ALREADY_REGISTERED_CODE,
} from '@/libs/better-auth/utils/passkey';
import { resolveSignInRedirect } from '@/utils/onboardingRedirect';

import { type AuthErrorLike, translateAuthError } from '../utils/translateAuthError';

/** `legacy` passkeys were created before the deployment changed the domain they are bound to. */
export type PasskeyKind = 'current' | 'legacy';

/** Stored as the last used provider, next to the SSO provider ids. */
export const PASSKEY_PROVIDER = 'passkey';

/** Deleting the replaced passkey holds the person on the page no longer than this. */
const DELETE_TIMEOUT = 5000;

/** Never rejects: the person is signed in, and Settings still lists a passkey that stayed. */
const deletePasskeyByCredential = async (credentialID: string) => {
  try {
    const list = await passkey.listUserPasskeys();
    if (list.error) throw list.error;
    const used = list.data.find((item) => item.credentialID === credentialID);
    if (!used) return;
    const { error } = await passkey.deletePasskey({ id: used.id });
    if (error) throw error;
  } catch (error) {
    console.error('Failed to delete the legacy passkey:', error);
  }
};

interface UsePasskeySignInOptions {
  /** Signed in with a legacy passkey: offer a new one before leaving the page. */
  onLegacySignIn: () => void;
  /** Signed in, and this device holds a passkey that the passkey button can offer next time. */
  onSignedIn: () => void;
}

export const usePasskeySignIn = ({ onLegacySignIn, onSignedIn }: UsePasskeySignInOptions) => {
  const { t } = useTranslation(['auth', 'authError']);
  const [searchParams] = useSearchParams();
  const appOrigin = useAuthServerConfigStore((s) => s.serverConfig.appOrigin);
  const disableEmailPassword = useAuthServerConfigStore(
    (s) => s.serverConfig.disableEmailPassword || false,
  );
  const enableLegacyPasskey = useAuthServerConfigStore(
    (s) => s.serverConfig.enableLegacyPasskey || false,
  );
  // This page is prerendered, so assume support and correct it after mount.
  const [supported, setSupported] = useState(true);
  const [passkeyLoading, setPasskeyLoading] = useState<PasskeyKind | null>(null);
  const [passkeyError, setPasskeyError] = useState('');
  const [hasFailed, setHasFailed] = useState(false);
  const [creatingPasskey, setCreatingPasskey] = useState(false);
  const [createPasskeyError, setCreatePasskeyError] = useState('');
  /** The legacy passkey of this sign-in, when a new one replaces it. */
  const [replacedCredential, setReplacedCredential] = useState<string>();

  useEffect(() => {
    setSupported(isPasskeySupported());
  }, []);

  const continueToApp = () => {
    // callbackUrl targets the main app, outside this auth SPA: full page load required
    window.location.href = resolveSignInRedirect(searchParams.get('callbackUrl'), appOrigin);
  };

  const failSignIn = (message: string) => {
    setPasskeyError(message);
    setHasFailed(true);
    setPasskeyLoading(null);
  };

  const handlePasskeySignIn = async (kind: PasskeyKind) => {
    if (passkeyLoading) return;
    setPasskeyLoading(kind);
    setPasskeyError('');
    // Not awaited: browsers only open the passkey prompt shortly after the click.
    void trackLoginOrSignupClicked({
      provider: PASSKEY_PROVIDER,
      spm: kind === 'legacy' ? 'signin.legacy_passkey.click' : 'signin.passkey.click',
    });

    try {
      const result = await (kind === 'legacy' ? signInWithLegacyPasskey() : signIn.passkey());
      if (result.error) {
        const error = result.error as AuthErrorLike;
        const promptEnded = isPasskeyPromptEnded(error.code);
        if (!promptEnded) console.error('Passkey sign in error:', error);
        failSignIn(
          (!promptEnded && translateAuthError(error, t)) || t('betterAuth.signin.passkey.failed'),
        );
        return;
      }
      if (kind === 'legacy' && 'webauthn' in result) {
        const { authenticatorAttachment, id } = result.webauthn.response;
        // The new passkey is created on this device. One used from elsewhere, such as a phone by QR
        // code, is still needed there, and browsers may not tell where it is.
        setReplacedCredential(authenticatorAttachment === 'platform' ? id : undefined);
      }
    } catch (error) {
      console.error('Passkey sign in error:', error);
      failSignIn(t('betterAuth.signin.passkey.failed'));
      return;
    }

    if (kind === 'legacy') {
      onLegacySignIn();
      return;
    }
    onSignedIn();
    // The button keeps loading until the browser leaves the page.
    continueToApp();
  };

  const handleCreatePasskey = async () => {
    if (creatingPasskey) return;
    setCreatingPasskey(true);
    setCreatePasskeyError('');

    try {
      const { error } = await passkey.addPasskey({ name: getDefaultPasskeyName() });
      // A new passkey is already on this device, which is what this step is for.
      if (error && (error as AuthErrorLike).code !== PASSKEY_ALREADY_REGISTERED_CODE) throw error;
      // Awaited, because leaving the page would cancel it.
      if (!error && replacedCredential)
        await Promise.race([deletePasskeyByCredential(replacedCredential), sleep(DELETE_TIMEOUT)]);
      onSignedIn();
      continueToApp();
    } catch (error) {
      if (!isPasskeyPromptEnded((error as AuthErrorLike).code))
        console.error('Failed to create passkey:', error);
      setCreatePasskeyError(t('betterAuth.signin.passkey.upgrade.failed'));
      setCreatingPasskey(false);
    }
  };

  return {
    createPasskeyError,
    creatingPasskey,
    handleCreatePasskey,
    handlePasskeySignIn,
    handleSkipCreatePasskey: continueToApp,
    passkeyError,
    passkeyLoading,
    /** Whether creating a new passkey deletes the legacy one just used. */
    replacesLegacyPasskey: !!replacedCredential,
    // SSO-only deployments keep every sign-in under the identity provider.
    showPasskey: supported && !disableEmailPassword,
    /** Offered only after a failed attempt, because most people have no legacy passkey. */
    showLegacyPasskey: enableLegacyPasskey && hasFailed,
  };
};
