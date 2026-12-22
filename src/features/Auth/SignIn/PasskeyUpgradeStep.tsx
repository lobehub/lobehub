import { Button, Flexbox, Icon } from '@lobehub/ui';
import { KeyRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import AuthCard from '@/features/AuthCard';

interface PasskeyUpgradeStepProps {
  creating: boolean;
  error?: string;
  onCreate: () => void;
  onSkip: () => void;
  /** Creating the new passkey deletes the one just used. */
  replacesOld: boolean;
}

/** Shown after signing in with a legacy passkey; the person is already signed in. */
export const PasskeyUpgradeStep = ({
  creating,
  error,
  onCreate,
  onSkip,
  replacesOld,
}: PasskeyUpgradeStepProps) => {
  const { t } = useTranslation('auth');

  return (
    <AuthCard
      title={t('betterAuth.signin.passkey.upgrade.title')}
      subtitle={
        replacesOld
          ? t('betterAuth.signin.passkey.upgrade.description')
          : t('betterAuth.signin.passkey.upgrade.descriptionOtherDevice')
      }
    >
      <Flexbox gap={12}>
        <Button
          block
          icon={<Icon icon={KeyRound} />}
          loading={creating}
          size="large"
          variant="primary"
          onClick={onCreate}
        >
          {t('betterAuth.signin.passkey.upgrade.create')}
        </Button>
        {error && <InlineErrorText>{error}</InlineErrorText>}
        {/* Stays enabled while creating: the browser prompt can hang, and the person is signed in. */}
        <Button block size="large" onClick={onSkip}>
          {t('betterAuth.signin.passkey.upgrade.skip')}
        </Button>
      </Flexbox>
    </AuthCard>
  );
};
