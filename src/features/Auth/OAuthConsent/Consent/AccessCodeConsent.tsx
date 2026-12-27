'use client';

import { Flexbox } from '@lobehub/ui';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ClientAccessPageProps } from '@/business/client/BusinessClientAccessPage';

import AccessCodeActions from './AccessCodeActions';
import ConsentAccount from './ConsentAccount';
import ConsentHeader from './ConsentHeader';

/**
 * The generic page shown instead of the consent screen when the deployment gates the client and
 * the user has no access yet. The signed-in account is shown with an in-place switch, since an
 * account that already has access needs no code.
 */
const AccessCodeConsent = memo<ClientAccessPageProps>(({ clientId, clientMetadata, uid }) => {
  const { t } = useTranslation('oauth');
  const [isSwitching, setIsSwitching] = useState(false);
  const clientDisplayName = clientMetadata?.clientName || clientId;

  return (
    <Flexbox gap={20} style={{ paddingBlock: 8 }} width={'min(100%,400px)'}>
      <ConsentHeader
        clientDisplayName={clientDisplayName}
        description={t('consent.accessCode.description', { clientName: clientDisplayName })}
        isFirstParty={clientMetadata.isFirstParty}
        logoUrl={clientMetadata.logo}
        title={t('consent.accessCode.title')}
      />
      <ConsentAccount switching={isSwitching} uid={uid} onSwitch={() => setIsSwitching(true)} />
      <AccessCodeActions clientId={clientId} showSwitchAccount={false} uid={uid} />
    </Flexbox>
  );
});

AccessCodeConsent.displayName = 'AccessCodeConsent';

export default AccessCodeConsent;
