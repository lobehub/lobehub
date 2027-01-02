'use client';

import { BRANDING_NAME } from '@lobechat/business-const';
import { Button, cssVar, Flexbox, Icon, Input, InputPassword, Text } from '@lobehub/ui';
import { Form } from '@lobehub/ui/form';
import { Lock, Mail } from 'lucide-react';
import { type CSSProperties, type ReactNode, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';

import InlineErrorText from '@/components/InlineErrorText';
import { AuthCard } from '@/features/AuthCard';
import AuthAgreement from '@/features/AuthShell/AuthAgreement';
import { trackLoginOrSignupClicked } from '@/features/User/UserLoginOrSignup/trackLoginOrSignupClicked';

import { EMAIL_REGEX } from '../SignIn/SignInEmailStep';
import { useSignUp } from './useSignUp';

// Same as the sign-in page's "No account? Create one" link, so the two pages match.
const INLINE_LINK_STYLE: CSSProperties = {
  color: cssVar.colorPrimary,
  textDecoration: 'underline',
};

const FIELD_STYLE: CSSProperties = { gap: 0, paddingBlock: '0 24px' };

export interface BetterAuthSignUpFormProps {
  /** Prompt before the "Sign in" link in the footer. Defaults to "Already have an account?". */
  hasAccountText?: ReactNode;
  /** Application logo above the title. The title centers under it. */
  logo?: ReactNode;
  /**
   * Content above the email form, such as provider sign-in buttons. It receives the form's
   * agreement gate, so signing up through a provider asks for the same terms consent.
   */
  renderProviders?: (continueWithAgreement: (action: () => void) => void) => ReactNode;
  /** Submit button label. Defaults to "Sign up". */
  submitText?: ReactNode;
  /** Card title. Defaults to "Create a {{appName}} account" with the LobeHub brand. */
  title?: ReactNode;
}

const BetterAuthSignUpForm = ({
  hasAccountText,
  logo,
  renderProviders,
  submitText,
  title,
}: BetterAuthSignUpFormProps) => {
  const {
    agreementChecked,
    businessElement,
    continueWithAgreement,
    form,
    formError,
    loading,
    setAgreementChecked,
  } = useSignUp();

  const { t } = useTranslation('auth');
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const email = searchParams.get('email');
    if (email) {
      form.setValue('email', email);
      passwordInputRef.current?.focus();
    } else {
      emailInputRef.current?.focus();
    }
  }, [searchParams, form]);

  // The address typed here goes along, so it is not asked for twice.
  const getSignInUrl = () => {
    const params = new URLSearchParams(searchParams);
    const email = form.getValue('email');
    if (email) params.set('email', email);
    return `/signin?${params.toString()}`;
  };

  const footer = (
    <Text align={'center'} fontSize={13} type={'secondary'}>
      {hasAccountText ?? t('betterAuth.signup.hasAccount')}{' '}
      <Link
        style={INLINE_LINK_STYLE}
        to={`/signin?${searchParams.toString()}`}
        onClick={(event) => {
          event.preventDefault();
          void trackLoginOrSignupClicked({ spm: 'signup.go_to_signin.click' }).finally(() => {
            navigate(getSignInUrl());
          });
        }}
      >
        {t('betterAuth.signup.signinLink')}
      </Link>
    </Text>
  );

  const card = (
    <AuthCard
      centered={!!logo}
      footer={footer}
      title={title ?? t('betterAuth.signup.cardTitle', { appName: BRANDING_NAME })}
    >
      {renderProviders?.(continueWithAgreement)}
      <Form form={form} gap={0} layout="vertical">
        <Form.Field
          name="email"
          style={FIELD_STYLE}
          validate={(value: string) => {
            if (!value) return t('betterAuth.errors.emailRequired');
            if (!EMAIL_REGEX.test(value)) return t('betterAuth.errors.signupEmailInvalid');
          }}
        >
          <Input
            aria-label={t('betterAuth.signup.emailLabel')}
            autoComplete="email"
            inputMode="email"
            placeholder={t('betterAuth.signup.emailPlaceholder')}
            ref={emailInputRef}
            size="large"
            type="email"
            prefix={
              <Icon
                icon={Mail}
                style={{
                  marginInline: 6,
                }}
              />
            }
          />
        </Form.Field>
        <Form.Field
          name="password"
          style={FIELD_STYLE}
          validateOn="blur"
          validate={(value: string) => {
            if (!value) return t('betterAuth.errors.passwordRequired');
            if (value.length < 8) return t('betterAuth.errors.passwordMinLength');
            if (value.length > 64) return t('betterAuth.errors.passwordMaxLength');
            if (!/[a-z]/i.test(value) || !/\d/.test(value))
              return t('betterAuth.errors.passwordFormat');
          }}
        >
          <InputPassword
            aria-label={t('betterAuth.signup.passwordLabel')}
            autoComplete="new-password"
            placeholder={t('betterAuth.signup.passwordPlaceholder')}
            ref={passwordInputRef}
            size="large"
            prefix={
              <Icon
                icon={Lock}
                style={{
                  marginInline: 6,
                }}
              />
            }
          />
        </Form.Field>
        <Form.Field
          deps={['password']}
          name="confirmPassword"
          style={FIELD_STYLE}
          validate={(value: string, values: { password: string }) => {
            if (!value) return t('betterAuth.errors.confirmPasswordRequired');
            if (values.password !== value) return t('betterAuth.errors.passwordMismatch');
          }}
        >
          <InputPassword
            aria-label={t('betterAuth.signup.confirmPasswordLabel')}
            autoComplete="new-password"
            placeholder={t('betterAuth.signup.confirmPasswordPlaceholder')}
            size="large"
            prefix={
              <Icon
                icon={Lock}
                style={{
                  marginInline: 6,
                }}
              />
            }
          />
        </Form.Field>

        {businessElement && <div style={{ paddingBlockEnd: 24 }}>{businessElement}</div>}

        <AuthAgreement checked={agreementChecked} onChange={setAgreementChecked} />
        {formError && <InlineErrorText style={{ marginBlockEnd: 12 }}>{formError}</InlineErrorText>}
        <Button block htmlType="submit" loading={loading} size="large" variant="primary">
          {submitText ?? t('betterAuth.signup.submit')}
        </Button>
      </Form>
    </AuthCard>
  );

  if (!logo) return card;

  return (
    <Flexbox align={'center'} gap={24} width={'min(100%,440px)'}>
      {logo}
      {card}
    </Flexbox>
  );
};

export default BetterAuthSignUpForm;
