'use client';

import { Avatar, Block, Button, Flexbox, Skeleton, Text } from '@lobehub/ui';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AuthCard from '@/features/AuthCard';
import { useSession } from '@/libs/better-auth/auth-client';
import type { OidcClientMetadata } from '@/types/oidc';
import { findAppSignIn } from '@/utils/oidcAppSignIn';

import OAuthApplicationLogo from './OAuthApplicationLogo';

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
  const avatar = session?.user?.image || '';
  const nickName = session?.user?.name || '';

  const [isLoading, setIsLoading] = React.useState(false);
  const [isSwitching, setIsSwitching] = React.useState(false);
  // An app with its own sign-in pages may have no account switcher, so its confirmation offers one.
  const canSwitchAccount = !!findAppSignIn(clientId);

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
            {canSwitchAccount && (
              <form
                action={`/oidc/app-sign-in/${encodeURIComponent(uid)}/switch-account`}
                method="post"
                style={{ width: '100%' }}
                onSubmit={() => setIsSwitching(true)}
              >
                <Button
                  block
                  data-testid="oauth-switch-account"
                  disabled={!isUserStateInit || isLoading}
                  htmlType="submit"
                  loading={isSwitching}
                  size="large"
                  variant="text"
                >
                  {t('login.switchAccount')}
                </Button>
              </form>
            )}
          </Flexbox>
        }
      >
        <Block padding={16} variant={'outlined'}>
          {isUserStateInit ? (
            <Flexbox horizontal align={'center'} gap={16}>
              <Avatar alt={nickName || ''} avatar={avatar} shape={'square'} size={40} />
              <Text fontSize={18} weight={500}>
                {nickName}
              </Text>
            </Flexbox>
          ) : (
            <Flexbox horizontal gap={16}>
              <Skeleton.Avatar shape={'square'} size={40} />
              <Skeleton height={36} />
            </Flexbox>
          )}
        </Block>
      </AuthCard>
    </Flexbox>
  );
});

LoginConfirmClient.displayName = 'LoginConfirmClient';

export default LoginConfirmClient;
