'use client';

import { Button, Flexbox } from '@lobehub/ui';
import { memo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { OidcClientMetadata } from '@/types/oidc';

import DesktopSignInNotice from '../DesktopSignInNotice';
import ConsentAccount from './ConsentAccount';
import ConsentActions from './ConsentActions';
import ConsentHeader from './ConsentHeader';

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
    <Flexbox gap={20} style={{ paddingBlockStart: 8 }} width={'min(100%,400px)'}>
      <ConsentHeader
        clientDisplayName={clientDisplayName}
        isFirstParty={clientMetadata.isFirstParty}
        logoUrl={clientMetadata.logo}
        title={t('login.title', { clientName: clientDisplayName })}
      />
      <Flexbox gap={16}>
        <ConsentAccount
          disabled={isLoading}
          switching={isSwitching}
          uid={uid}
          onSwitch={() => setIsSwitching(true)}
        />
        <DesktopSignInNotice clientDisplayName={clientDisplayName} />
      </Flexbox>
      <ConsentActions>
        <form action="/oidc/consent" method="post" style={{ width: '100%' }}>
          <input name="uid" type="hidden" value={uid} />
          <input defaultValue="accept" name="consent" ref={consentInputRef} type="hidden" />
          <Flexbox horizontal gap={12}>
            <Button
              block
              data-testid="oauth-consent-deny"
              disabled={isLoading || isSwitching}
              htmlType="submit"
              size={'large'}
              style={{ flex: 1 }}
              onClick={() => {
                if (consentInputRef.current) consentInputRef.current.value = 'deny';
              }}
            >
              {t('desktop.cancel')}
            </Button>
            <Button
              block
              data-testid="oauth-consent-accept"
              disabled={isSwitching}
              htmlType="submit"
              loading={isLoading}
              size={'large'}
              style={{ flex: 1 }}
              variant="primary"
              onClick={() => {
                if (consentInputRef.current) consentInputRef.current.value = 'accept';
                setIsLoading(true);
              }}
            >
              {t('login.button')}
            </Button>
          </Flexbox>
        </form>
      </ConsentActions>
    </Flexbox>
  );
});

DesktopConsent.displayName = 'DesktopConsent';

export default DesktopConsent;
