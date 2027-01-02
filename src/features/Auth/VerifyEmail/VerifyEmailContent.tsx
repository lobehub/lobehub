import { Button, Flexbox, InputOTP, Text } from '@lobehub/ui';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';

import { useVerifyEmail, VERIFICATION_CODE_LENGTH } from './useVerifyEmail';

interface VerifyEmailContentProps {
  callbackUrl: string;
  email: string | null;
}

export const VerifyEmailContent = ({ email, callbackUrl }: VerifyEmailContentProps) => {
  const { t } = useTranslation('auth');
  const {
    code,
    codeError,
    handleCodeChange,
    handleResendEmail,
    resendCooldown,
    resendError,
    resending,
    verifying,
  } = useVerifyEmail({ callbackUrl, email });
  // A sign-in by username knows no address to check a code against; the link still works.
  const canEnterCode = !!email?.includes('@');

  return (
    <Flexbox gap={16}>
      {canEnterCode && (
        <Flexbox align={'center'} gap={12}>
          <Text align={'center'} type={'secondary'}>
            {t('betterAuth.verifyEmail.code.hint')}
          </Text>
          <InputOTP
            autoFocus
            aria-label={t('betterAuth.verifyEmail.code.label')}
            autoComplete={'one-time-code'}
            disabled={verifying}
            length={VERIFICATION_CODE_LENGTH}
            size={'large'}
            value={code}
            onChange={handleCodeChange}
          />
          {codeError && <InlineErrorText>{codeError}</InlineErrorText>}
        </Flexbox>
      )}
      <Button
        disabled={resendCooldown > 0}
        icon={<RefreshCw size="1em" />}
        loading={resending}
        size="large"
        onClick={handleResendEmail}
      >
        {resendCooldown > 0
          ? t('betterAuth.verifyEmail.resend.countdown', { seconds: resendCooldown })
          : t('betterAuth.verifyEmail.resend.button')}
      </Button>
      {resendError && <InlineErrorText>{resendError}</InlineErrorText>}
      <Text align={'center'} fontSize={13} type={'secondary'}>
        {t('betterAuth.verifyEmail.checkSpam')}
      </Text>
    </Flexbox>
  );
};
