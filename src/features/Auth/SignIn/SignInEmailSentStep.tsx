import { Block, Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { MailCheck, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import AuthCard from '@/features/AuthCard';

export type SentEmailType = 'magicLink' | 'resetPassword';

export interface SignInEmailSentStepProps {
  /** Email, or the username the user signed in with */
  email: string;
  onBack: () => void;
  onResend: () => Promise<void>;
  /** Why the last resend failed, shown right under the Resend button */
  sendError?: string;
  sending: boolean;
  type: SentEmailType;
}

export const SignInEmailSentStep = ({
  email,
  onBack,
  onResend,
  sendError,
  sending,
  type,
}: SignInEmailSentStepProps) => {
  const { t } = useTranslation('auth');

  // A username sign-in only knows the username; the server sends to the account's email.
  const isUsername = !email.includes('@');
  const description =
    type === 'magicLink'
      ? isUsername
        ? t('betterAuth.signin.emailSent.magicLinkDescriptionForUsername', { username: email })
        : t('betterAuth.signin.emailSent.magicLinkDescription', { email })
      : isUsername
        ? t('betterAuth.signin.emailSent.resetPasswordDescriptionForUsername', { username: email })
        : t('betterAuth.signin.emailSent.resetPasswordDescription', { email });

  return (
    <AuthCard
      subtitle={description}
      title={t('betterAuth.signin.emailSent.title')}
      footer={
        <Text align={'center'} fontSize={13} style={{ marginTop: 16 }} type={'secondary'}>
          <a
            role="button"
            style={{ color: 'inherit', cursor: 'pointer', textDecoration: 'underline' }}
            tabIndex={0}
            onClick={onBack}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onBack();
              }
            }}
          >
            {t('betterAuth.signin.emailSent.changeEmail')}
          </a>
        </Text>
      }
    >
      <Flexbox gap={16}>
        <Block horizontal align={'center'} gap={12} padding={16}>
          <Icon icon={MailCheck} />
          <Text type={'secondary'}>{t('betterAuth.signin.emailSent.checkSpam')}</Text>
        </Block>
        <Button
          block
          icon={<Icon icon={RefreshCw} />}
          loading={sending}
          size="large"
          onClick={onResend}
        >
          {t('betterAuth.signin.emailSent.resend')}
        </Button>
        {sendError && <InlineErrorText>{sendError}</InlineErrorText>}
      </Flexbox>
    </AuthCard>
  );
};
