import { BRANDING_NAME } from '@lobechat/business-const';
import { Alert, Badge, Button, Divider, Flexbox, Icon, Input, Text } from '@lobehub/ui';
import { Form, type FormInstance } from '@lobehub/ui/form';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { KeyRound, Mail } from 'lucide-react';
import { type CSSProperties, type ReactElement, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import AuthIcons from '@/components/AuthIcons';
import InlineErrorText from '@/components/InlineErrorText';
import AuthCard from '@/features/AuthCard';
import AuthAgreement from '@/features/AuthShell/AuthAgreement';

import { handleAuthInputMouseDown } from '../utils/handleAuthInputMouseDown';
import { PASSKEY_PROVIDER, type PasskeyKind } from './usePasskeySignIn';

const styles = stylex.create({
  inlineLink: { cursor: 'pointer', color: cssVar.colorPrimary, textDecoration: 'underline' },
});

export const EMAIL_REGEX = /^[^\s@]+@[^\s@][^\s.@]*\.[^\s@]+$/;
export const USERNAME_REGEX = /^\w+$/;

// Pin both the provider logo and the loading spinner to the same spot so the
// spinner doesn't jump when a social button enters its loading state.
const PROVIDER_ICON_STYLE: CSSProperties = {
  insetInlineStart: 12,
  position: 'absolute',
  top: '50%',
  transform: 'translateY(-50%)',
};

// Turn a provider id into a display name, e.g. "google" -> "Google".
export const getProviderName = (provider: string) =>
  provider.toLowerCase().replaceAll(/(^|[_-])([a-z])/g, (_, __, c) => c.toUpperCase());

/** "Continue with Google", localized when the provider has a translated label. */
export const getProviderLabel = (
  provider: string,
  t: (key: string, options: { defaultValue: string }) => string,
) => {
  const normalized = getProviderName(provider);
  const normalizedKey = normalized.replaceAll(/[^\da-z]/gi, '');
  const key = `betterAuth.signin.continueWith${normalizedKey}`;
  return t(key, { defaultValue: `Continue with ${normalized}` });
};

export interface SignInEmailStepProps {
  agreementChecked: boolean;
  continueWithAgreement: (continueAction: () => void) => void;
  disableEmailPassword?: boolean;
  /** Resolved email shown when the card switches to the social-only hint */
  email?: string;
  form: FormInstance<{ email: string }>;
  isSocialOnly: boolean;
  lastAuthProvider?: string | null;
  loading: boolean;
  oAuthSSOProviders: string[];
  onGoToSignup: () => void;
  onPasskeySignIn: (kind: PasskeyKind) => void;
  onResetEmail: () => void;
  onSetPassword: () => void;
  onSocialSignIn: (provider: string) => void;
  /** Why the last passkey attempt ended without signing in, shown under the passkey button */
  passkeyError?: string;
  passkeyLoading: PasskeyKind | null;
  /** Why sending the "set a password" email failed, shown under the social-only hint */
  sendError?: string;
  serverConfigInit: boolean;
  sessionExpired?: boolean;
  setAgreementChecked: (checked: boolean) => void;
  showLegacyPasskey: boolean;
  showPasskey: boolean;
  /** Provider whose sign-in just failed; explained under the provider buttons */
  socialErrorProvider?: string | null;
  socialLoading: string | null;
}

export const SignInEmailStep = ({
  agreementChecked,
  continueWithAgreement,
  disableEmailPassword,
  email,
  form,
  isSocialOnly,
  lastAuthProvider,
  loading,
  oAuthSSOProviders,
  passkeyError,
  passkeyLoading,
  sendError,
  serverConfigInit,
  sessionExpired,
  setAgreementChecked,
  showLegacyPasskey,
  showPasskey,
  socialErrorProvider,
  socialLoading,
  onGoToSignup,
  onPasskeySignIn,
  onResetEmail,
  onSetPassword,
  onSocialSignIn,
}: SignInEmailStepProps) => {
  const { t } = useTranslation('auth');
  const emailInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    emailInputRef.current?.focus();
  }, []);

  const divider = (
    <Divider style={{ marginBlock: 16 }}>
      <Text fontSize={12} type={'secondary'}>
        {t('betterAuth.signin.orContinueWith')}
      </Text>
    </Divider>
  );

  // Config is injected synchronously via window.__SERVER_CONFIG__, so the email
  // form is the primary path unless the account is social-only.
  const showEmailForm = !disableEmailPassword && !isSocialOnly;

  const withLastUsed = (id: string, button: ReactElement, visible: boolean) =>
    visible && id === lastAuthProvider ? (
      <Badge
        color="var(--lobe-color-info)"
        count={t('betterAuth.signin.lastUsed')}
        key={id}
        style={{ display: 'block', width: '100%' }}
      >
        {button}
      </Badge>
    ) : (
      button
    );

  return (
    <AuthCard
      subtitle={isSocialOnly && email ? email : undefined}
      title={t('signin.subtitle', { appName: BRANDING_NAME })}
    >
      {sessionExpired && (
        <Alert
          showIcon
          message={t('betterAuth.signin.sessionExpired')}
          style={{ marginBlockEnd: 12 }}
          type="warning"
          variant="filled"
        />
      )}
      {serverConfigInit && (oAuthSSOProviders.length > 0 || showPasskey) && (
        <Flexbox gap={12}>
          {oAuthSSOProviders.map((provider) =>
            withLastUsed(
              provider,
              <Button
                block
                htmlType="button"
                icon={<Icon icon={AuthIcons(provider, '1em')} />}
                key={provider}
                loading={socialLoading === provider}
                size="large"
                styles={{ icon: PROVIDER_ICON_STYLE }}
                variant="secondary"
                onClick={() =>
                  continueWithAgreement(() => {
                    onSocialSignIn(provider);
                  })
                }
              >
                {getProviderLabel(provider, t)}
              </Button>,
              oAuthSSOProviders.length > 1 || !disableEmailPassword,
            ),
          )}
          {socialErrorProvider && (
            <InlineErrorText>
              {t('betterAuth.signin.socialFailed', {
                provider: getProviderName(socialErrorProvider),
              })}
            </InlineErrorText>
          )}
          {showPasskey &&
            withLastUsed(
              PASSKEY_PROVIDER,
              <Button
                block
                disabled={passkeyLoading === 'legacy'}
                htmlType="button"
                icon={<Icon icon={KeyRound} />}
                loading={passkeyLoading === 'current'}
                size="large"
                styles={{ icon: PROVIDER_ICON_STYLE }}
                variant="secondary"
                onClick={() => continueWithAgreement(() => onPasskeySignIn('current'))}
              >
                {t('betterAuth.signin.passkey.button')}
              </Button>,
              true,
            )}
          {passkeyError && <InlineErrorText>{passkeyError}</InlineErrorText>}
          {showPasskey && showLegacyPasskey && (
            <Button
              block
              disabled={passkeyLoading === 'current'}
              htmlType="button"
              loading={passkeyLoading === 'legacy'}
              variant="text"
              onClick={() => continueWithAgreement(() => onPasskeySignIn('legacy'))}
            >
              {t('betterAuth.signin.passkey.useLegacy')}
            </Button>
          )}
          {showEmailForm && divider}
        </Flexbox>
      )}
      {serverConfigInit && disableEmailPassword && oAuthSSOProviders.length === 0 && (
        <Alert showIcon description={t('betterAuth.signin.ssoOnlyNoProviders')} type="warning" />
      )}
      {showEmailForm && (
        <div onMouseDown={handleAuthInputMouseDown}>
          <Form form={form} gap={0} layout="vertical">
            <Form.Field
              name="email"
              style={{ gap: 0, paddingBlock: '0 24px' }}
              validateOn="submit"
              validate={(value: string) => {
                if (!value) return t('betterAuth.errors.emailRequired');
                const trimmedValue = value.trim();
                if (EMAIL_REGEX.test(trimmedValue) || USERNAME_REGEX.test(trimmedValue)) return;
                return t('betterAuth.errors.emailInvalid');
              }}
            >
              <Input
                autoComplete="username"
                inputMode="email"
                placeholder={t('betterAuth.signin.emailPlaceholder')}
                prefix={<Icon icon={Mail} style={{ marginInline: 6 }} />}
                ref={emailInputRef}
                size="large"
              />
            </Form.Field>
            <AuthAgreement checked={agreementChecked} onChange={setAgreementChecked} />
            <Button block htmlType="submit" loading={loading} size="large" variant="primary">
              {t('betterAuth.signin.nextStep')}
            </Button>
          </Form>
        </div>
      )}
      {isSocialOnly && (
        <Alert
          showIcon
          style={{ marginTop: 12 }}
          type="info"
          description={
            <>
              {t('betterAuth.signin.socialOnlyHint')}{' '}
              <a
                {...stylex.props(styles.inlineLink)}
                role="button"
                tabIndex={0}
                onClick={onSetPassword}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSetPassword();
                  }
                }}
              >
                {t('betterAuth.signin.setPassword')}
              </a>
            </>
          }
        />
      )}
      {isSocialOnly && sendError && (
        <InlineErrorText style={{ marginTop: 12 }}>{sendError}</InlineErrorText>
      )}
      {isSocialOnly && (
        <Text align={'center'} fontSize={13} style={{ marginTop: 12 }} type={'secondary'}>
          <a
            {...stylex.props(styles.inlineLink)}
            role="button"
            tabIndex={0}
            onClick={onResetEmail}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onResetEmail();
              }
            }}
          >
            {t('betterAuth.signin.emailSent.changeEmail')}
          </a>
        </Text>
      )}
      {!showEmailForm && <AuthAgreement />}
      {showEmailForm && (
        <Text align={'center'} fontSize={13} style={{ marginTop: 16 }} type={'secondary'}>
          {t('betterAuth.signin.noAccount')}{' '}
          <a
            {...stylex.props(styles.inlineLink)}
            role="button"
            tabIndex={0}
            onClick={onGoToSignup}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onGoToSignup();
              }
            }}
          >
            {t('betterAuth.signin.signupLink')}
          </a>
        </Text>
      )}
    </AuthCard>
  );
};
