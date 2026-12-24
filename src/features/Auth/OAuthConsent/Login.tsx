'use client';

import { isDesktopOidcClient } from '@lobechat/const';
import { Button, Flexbox } from '@lobehub/ui';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useSession } from '@/libs/better-auth/auth-client';
import type { OidcClientMetadata } from '@/types/oidc';

import ConsentAccount from './Consent/ConsentAccount';
import ConsentActions from './Consent/ConsentActions';
import ConsentHeader from './Consent/ConsentHeader';
import { redirectHostOf } from './Consent/scopeItems';
import DesktopSignInNotice from './DesktopSignInNotice';

interface LoginConfirmProps {
  clientId: string;
  clientMetadata: OidcClientMetadata;
  redirectUri?: string;
  uid: string;
}

/** Confirms that the signed-in account is the one to sign in to the client with. */
const LoginConfirmClient = memo<LoginConfirmProps>(
  ({ clientId, uid, clientMetadata, redirectUri }) => {
    const { t } = useTranslation('oauth');

    const clientDisplayName = clientMetadata?.clientName || clientId;

    const { data: session, isPending } = useSession();
    const isUserStateInit = !isPending && !!session;

    const [isLoading, setIsLoading] = React.useState(false);
    const [isSwitching, setIsSwitching] = React.useState(false);

    return (
      <Flexbox gap={20} style={{ paddingBlockStart: 8 }} width={'min(100%,400px)'}>
        <ConsentHeader
          clientDisplayName={clientDisplayName}
          host={redirectHostOf(redirectUri)}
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
          {isDesktopOidcClient(clientId) && (
            <DesktopSignInNotice clientDisplayName={clientDisplayName} />
          )}
        </Flexbox>
        <ConsentActions>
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
              {t('login.button')}
            </Button>
          </form>
        </ConsentActions>
      </Flexbox>
    );
  },
);

LoginConfirmClient.displayName = 'LoginConfirmClient';

export default LoginConfirmClient;
