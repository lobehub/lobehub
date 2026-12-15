'use client';

import { isDesktopOidcClient } from '@lobechat/const';
import { Button, Flexbox } from '@lobehub/ui';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AuthCard from '@/features/AuthCard';
import { useSession } from '@/libs/better-auth/auth-client';
import type { OidcClientMetadata } from '@/types/oidc';

import DesktopSignInNotice from './DesktopSignInNotice';
import OAuthApplicationLogo from './OAuthApplicationLogo';
import SignedInAccount from './SignedInAccount';
import SwitchAccountForm from './SwitchAccountForm';

interface LoginConfirmProps {
  clientId: string;
  clientMetadata: OidcClientMetadata;
  uid: string;
}

const LoginConfirmClient = memo<LoginConfirmProps>(({ clientId, uid, clientMetadata }) => {
  const { t } = useTranslation('oauth'); // Assuming translations are in 'oauth'

  const clientDisplayName = clientMetadata?.clientName || 'the application';

  const { data: session, isPending } = useSession();
  const isUserStateInit = !isPending && !!session;

  const [isLoading, setIsLoading] = React.useState(false);
  const [isSwitching, setIsSwitching] = React.useState(false);

  const titleText = t('login.title', { clientName: clientDisplayName });
  const descriptionText = t('login.description', { clientName: clientDisplayName });
  const buttonText = t('login.button'); // Or "Continue"

  return (
    <Flexbox gap={16} width={'min(100%,400px)'}>
      <OAuthApplicationLogo
        clientDisplayName={clientDisplayName}
        isFirstParty={clientMetadata.isFirstParty}
        logoUrl={clientMetadata.logo}
      />
      <AuthCard
        centered
        subtitle={descriptionText}
        title={titleText}
        footer={
          <Flexbox gap={8} width={'100%'}>
            <form
              action="/oidc/consent"
              method="post"
              style={{ width: '100%' }}
              onSubmit={() => setIsLoading(true)}
            >
              <input name="uid" type="hidden" value={uid} />
              <input name="consent" type="hidden" value="accept" />
              <Button
                block
                data-testid="oauth-consent-accept"
                disabled={!isUserStateInit || isSwitching}
                htmlType="submit"
                loading={isLoading}
                size="large"
                variant="primary"
              >
                {buttonText}
              </Button>
            </form>
            <SwitchAccountForm
              clientId={clientId}
              disabled={!isUserStateInit || isLoading}
              loading={isSwitching}
              uid={uid}
              onSubmit={() => setIsSwitching(true)}
            />
          </Flexbox>
        }
      >
        <Flexbox gap={16}>
          <SignedInAccount />
          {isDesktopOidcClient(clientId) && (
            <DesktopSignInNotice clientDisplayName={clientDisplayName} />
          )}
        </Flexbox>
      </AuthCard>
    </Flexbox>
  );
});

LoginConfirmClient.displayName = 'LoginConfirmClient';

export default LoginConfirmClient;
