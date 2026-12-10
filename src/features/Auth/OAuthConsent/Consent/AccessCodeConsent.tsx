'use client';

import { Flexbox } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ClientAccessPageProps } from '@/business/client/BusinessClientAccessPage';
import AuthCard from '@/features/AuthCard';

import OAuthApplicationLogo from '../OAuthApplicationLogo';
import SignedInAccount from '../SignedInAccount';
import AccessCodeActions from './AccessCodeActions';

/**
 * The generic page shown instead of the consent screen when the deployment gates the client and
 * the user has no access yet. The signed-in account is shown, since an account that already has
 * access needs no code.
 */
const AccessCodeConsent = memo<ClientAccessPageProps>(({ clientId, clientMetadata, uid }) => {
  const { t } = useTranslation('oauth');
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
        footer={<AccessCodeActions clientId={clientId} uid={uid} />}
        subtitle={t('consent.accessCode.description', { clientName: clientDisplayName })}
        title={t('consent.accessCode.title')}
      >
        <SignedInAccount />
      </AuthCard>
    </Flexbox>
  );
});

AccessCodeConsent.displayName = 'AccessCodeConsent';

export default AccessCodeConsent;
