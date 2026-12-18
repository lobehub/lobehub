'use client';

import { Button, Flexbox } from '@lobehub/ui';
import { memo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AuthCard from '@/features/AuthCard';
import type { OidcClientMetadata } from '@/types/oidc';

import DesktopSignInNotice from '../DesktopSignInNotice';
import OAuthApplicationLogo from '../OAuthApplicationLogo';
import SignedInAccount from '../SignedInAccount';
import SwitchAccountForm from '../SwitchAccountForm';

interface DesktopConsentProps {
  clientId: string;
  clientMetadata: OidcClientMetadata;
  uid: string;
}

/** Asks the user to confirm a desktop app's sign-in before its code is issued. */
const DesktopConsent = memo<DesktopConsentProps>(({ clientId, clientMetadata, uid }) => {
  const { t } = useTranslation('oauth');
  const [isLoading, setIsLoading] = useState(false);
  const [isSwitching, setIsSwitching] = useState(false);
  const consentInputRef = useRef<HTMLInputElement>(null);

  const clientDisplayName = clientMetadata?.clientName || clientId;

  return (
    <Flexbox gap={16} width={'min(100%,400px)'}>
      <OAuthApplicationLogo
        clientDisplayName={clientDisplayName}
        isFirstParty={clientMetadata.isFirstParty}
        logoUrl={clientMetadata.logo}
      />
      <AuthCard
        centered
        subtitle={t('desktop.description', { clientName: clientDisplayName })}
        title={t('login.title', { clientName: clientDisplayName })}
        footer={
          <Flexbox gap={12} width={'100%'}>
            <form action="/oidc/consent" method="post" style={{ width: '100%' }}>
              <input name="uid" type="hidden" value={uid} />
              <input defaultValue="accept" name="consent" ref={consentInputRef} type="hidden" />
              <Flexbox gap={12}>
                <Button
                  block
                  data-testid="oauth-consent-accept"
                  disabled={isSwitching}
                  htmlType="submit"
                  loading={isLoading}
                  size={'large'}
                  variant="primary"
                  onClick={() => {
                    if (consentInputRef.current) consentInputRef.current.value = 'accept';
                    setIsLoading(true);
                  }}
                >
                  {t('login.button')}
                </Button>
                <Button
                  block
                  data-testid="oauth-consent-deny"
                  disabled={isLoading || isSwitching}
                  htmlType="submit"
                  size={'large'}
                  onClick={() => {
                    if (consentInputRef.current) consentInputRef.current.value = 'deny';
                  }}
                >
                  {t('desktop.cancel')}
                </Button>
              </Flexbox>
            </form>
            <SwitchAccountForm
              disabled={isLoading}
              loading={isSwitching}
              uid={uid}
              onSubmit={() => setIsSwitching(true)}
            />
          </Flexbox>
        }
      >
        <Flexbox gap={16}>
          <SignedInAccount />
          <DesktopSignInNotice clientDisplayName={clientDisplayName} />
        </Flexbox>
      </AuthCard>
    </Flexbox>
  );
});

DesktopConsent.displayName = 'DesktopConsent';

export default DesktopConsent;
