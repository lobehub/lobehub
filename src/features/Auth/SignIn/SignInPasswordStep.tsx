import { Button, Icon, InputPassword, Text } from '@lobehub/ui';
import { Form, type FormInstance } from '@lobehub/ui/form';
import { Lock } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import AuthCard from '@/features/AuthCard';

import { handleAuthInputMouseDown } from '../utils/handleAuthInputMouseDown';

export interface SignInPasswordStepProps {
  email: string;
  forgotLoading: boolean;
  form: FormInstance<{ password: string }>;
  loading: boolean;
  onBackToEmail: () => void;
  onForgotPassword: () => Promise<void>;
  /** Why sending the password reset email failed, shown under the "Forgot password?" link */
  sendError?: string;
}

export const SignInPasswordStep = ({
  email,
  form,
  forgotLoading,
  loading,
  onBackToEmail,
  onForgotPassword,
  sendError,
}: SignInPasswordStepProps) => {
  const { t } = useTranslation('auth');
  const passwordInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    passwordInputRef.current?.focus();
  }, []);

  return (
    <AuthCard
      subtitle={email}
      title={t('betterAuth.signin.passwordStep.title')}
      footer={
        <Text align={'center'} fontSize={13} style={{ marginTop: 8 }} type={'secondary'}>
          <a
            role="button"
            style={{ color: 'inherit', cursor: 'pointer', textDecoration: 'underline' }}
            tabIndex={0}
            onClick={onBackToEmail}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onBackToEmail();
              }
            }}
          >
            {t('betterAuth.signin.backToEmail')}
          </a>
        </Text>
      }
    >
      <div onMouseDown={handleAuthInputMouseDown}>
        <Form form={form} gap={0} layout="vertical">
          <Form.Field
            name="password"
            style={{ gap: 0, paddingBlock: '0 24px' }}
            validate={(value: string) =>
              value ? undefined : t('betterAuth.errors.passwordRequired')
            }
          >
            <InputPassword
              autoComplete="current-password"
              placeholder={t('betterAuth.signin.passwordPlaceholder')}
              prefix={<Icon icon={Lock} style={{ marginInline: 6 }} />}
              ref={passwordInputRef}
              size="large"
            />
          </Form.Field>
          <Button block htmlType="submit" loading={loading} size="large" variant="primary">
            {t('betterAuth.signin.submit')}
          </Button>
        </Form>
      </div>
      <Text align={'center'} fontSize={13} style={{ marginTop: 16 }} type={'secondary'}>
        <a
          aria-disabled={forgotLoading}
          role="button"
          tabIndex={0}
          style={{
            color: 'inherit',
            cursor: forgotLoading ? 'default' : 'pointer',
            opacity: forgotLoading ? 0.5 : 1,
            pointerEvents: forgotLoading ? 'none' : undefined,
            textDecoration: 'underline',
          }}
          onClick={onForgotPassword}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void onForgotPassword();
            }
          }}
        >
          {t('betterAuth.signin.forgotPassword')}
        </a>
      </Text>
      {sendError && <InlineErrorText style={{ marginTop: 12 }}>{sendError}</InlineErrorText>}
    </AuthCard>
  );
};
