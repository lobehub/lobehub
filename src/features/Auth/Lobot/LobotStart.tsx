'use client';

import { BRANDING_NAME } from '@lobechat/business-const';
import { Button, Flexbox } from '@lobehub/ui';
import { Lobot } from '@lobehub/ui/brand';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';

import AuthCard from '@/features/AuthCard';
import { trackLoginOrSignupClicked } from '@/features/User/UserLoginOrSignup/trackLoginOrSignupClicked';
import { LOBOT_APP_NAME, LOBOT_SIGNUP_PATH } from '@/utils/lobotAuth';

import { LOBOT_LOGO_SIZE } from './const';

/**
 * Where a signed-out user lands when a Lobot app asks to sign in. Lobot accounts are LobeHub
 * accounts: "Sign in with LobeHub" opens the full LobeHub sign-in page, and "Create an account"
 * opens Lobot's sign-up page. Both keep the query, so the OIDC authorization continues after.
 */
const LobotStart = () => {
  const { t } = useTranslation('auth');
  const navigate = useNavigate();
  const { search } = useLocation();

  // Navigation stays inside this SPA, so the click event does not need to finish first, and a
  // stalled analytics request must not leave the page's only two actions unresponsive.
  const go = (path: string, spm: string) => {
    void trackLoginOrSignupClicked({ spm });
    navigate(`${path}${search}`);
  };

  return (
    <Flexbox align={'center'} gap={24} width={'min(100%,440px)'}>
      <Lobot size={LOBOT_LOGO_SIZE} />
      <AuthCard centered title={t('lobot.start.title', { appName: LOBOT_APP_NAME })}>
        <Flexbox gap={12}>
          <Button
            block
            size="large"
            variant="secondary"
            onClick={() => go('/signin', 'lobot_start.signin.click')}
          >
            {t('lobot.start.signin', { brand: BRANDING_NAME })}
          </Button>
          <Button
            block
            size="large"
            variant="secondary"
            onClick={() => go(LOBOT_SIGNUP_PATH, 'lobot_start.signup.click')}
          >
            {t('lobot.start.signup')}
          </Button>
        </Flexbox>
      </AuthCard>
    </Flexbox>
  );
};

export default LobotStart;
