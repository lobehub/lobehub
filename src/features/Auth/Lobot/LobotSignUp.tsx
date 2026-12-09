'use client';

import { Lobot } from '@lobehub/ui/brand';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation } from 'react-router';

import { useAuthServerConfigStore } from '@/features/AuthShell/AuthServerConfigProvider';
import { LOBOT_APP_NAME } from '@/utils/lobotAuth';

import BetterAuthSignUpForm from '../SignUp/BetterAuthSignUpForm';
import { LOBOT_LOGO_SIZE } from './const';
import ProviderIconRow from './ProviderIconRow';

/**
 * Lobot's account creation page. Same account and sign-up API as LobeHub's `/signup`, with
 * Lobot's logo and title, and the providers condensed into one row of icons above the form.
 */
const LobotSignUp = () => {
  const { t } = useTranslation('auth');
  const { search } = useLocation();
  const disableEmailPassword = useAuthServerConfigStore(
    (s) => s.serverConfig.disableEmailPassword || false,
  );

  // Without email sign-up, providers are the only way in, and the sign-in page lists them all.
  if (disableEmailPassword) return <Navigate replace to={`/signin${search}`} />;

  return (
    <BetterAuthSignUpForm
      logo={<Lobot size={LOBOT_LOGO_SIZE} />}
      submitText={t('lobot.signup.submit')}
      title={t('betterAuth.signup.cardTitle', { appName: LOBOT_APP_NAME })}
      renderProviders={(continueWithAgreement) => (
        <ProviderIconRow continueWithAgreement={continueWithAgreement} />
      )}
    />
  );
};

export default LobotSignUp;
