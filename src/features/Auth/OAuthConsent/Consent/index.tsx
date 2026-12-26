'use client';

import { BRANDING_NAME } from '@lobechat/business-const';
import { Button, cssVar, Flexbox, Text } from '@lobehub/ui';
import React, { memo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import BusinessClientAccessPage from '@/business/client/BusinessClientAccessPage';
import type { OidcClientMetadata, OidcInteractionDetailsResponse } from '@/types/oidc';

import DesktopSignInNotice from '../DesktopSignInNotice';
import AccessCodeConsent from './AccessCodeConsent';
import { answersProgramOnDevice, appHostOf } from './appHost';
import BuiltinConsent from './BuiltinConsent';
import ConsentAccount from './ConsentAccount';
import ConsentActions from './ConsentActions';
import ConsentHeader from './ConsentHeader';
import { consentViewFor } from './consentView';
import DesktopConsent from './DesktopConsent';
import ReviewTarget from './ReviewTarget';
import { scopeItemsFor } from './scopeItems';
import ScopeList from './ScopeList';

interface ClientProps {
  acceptanceReview?: OidcInteractionDetailsResponse['acceptanceReview'];
  clientAccess?: OidcInteractionDetailsResponse['clientAccess'];
  clientId: string;
  clientMetadata: OidcClientMetadata;
  redirectUri?: string;
  scopes: string[];
  signInConfirmed?: boolean;
  uid: string;
}

const ConsentClient = memo<ClientProps>(
  ({
    acceptanceReview,
    clientAccess,
    uid,
    clientId,
    redirectUri,
    scopes,
    clientMetadata,
    signInConfirmed,
  }) => {
    const { t } = useTranslation('oauth');

    const [isLoading, setIsLoading] = useState(false);
    const [isSwitching, setIsSwitching] = useState(false);
    const consentInputRef = useRef<HTMLInputElement>(null);

    const clientDisplayName = clientMetadata?.clientName || clientId;
    const reviewDenied = acceptanceReview?.allowed === false;

    // Checked before the built-in auto-submit: a gated client must not authorize on mount.
    if (clientAccess?.allowed === false) {
      const pageProps = { clientId, clientMetadata, uid };
      return (
        <BusinessClientAccessPage {...pageProps} fallback={<AccessCodeConsent {...pageProps} />} />
      );
    }

    const view = consentViewFor({ clientId, signInConfirmed });
    if (view === 'auto') return <BuiltinConsent uid={uid} />;
    if (view === 'desktop') {
      return <DesktopConsent clientId={clientId} clientMetadata={clientMetadata} uid={uid} />;
    }

    const isThirdParty = clientMetadata.isFirstParty === false;

    return (
      <Flexbox gap={20} style={{ paddingBlockStart: 8 }} width={'min(100%,400px)'}>
        <ConsentHeader
          clientDisplayName={clientDisplayName}
          host={appHostOf(clientId, redirectUri)}
          isFirstParty={clientMetadata.isFirstParty}
          logoUrl={clientMetadata.logo}
          title={t('consent.connectTitle', {
            clientName: clientDisplayName,
            productName: BRANDING_NAME,
          })}
        />

        <Flexbox gap={16}>
          <ConsentAccount
            disabled={isLoading}
            switching={isSwitching}
            uid={uid}
            onSwitch={() => setIsSwitching(true)}
          />
          {/* Above the list, which can push what follows below the fold. */}
          {answersProgramOnDevice(clientId, redirectUri) && (
            <DesktopSignInNotice clientDisplayName={clientDisplayName} />
          )}
          {acceptanceReview && <ReviewTarget review={acceptanceReview} />}
          <ScopeList
            clientDisplayName={clientDisplayName}
            items={scopeItemsFor(scopes, acceptanceReview?.kind)}
          />
          {isThirdParty && (
            <Text fontSize={12} style={{ lineHeight: 1.6 }} type={'secondary'}>
              {t('consent.thirdParty.footnote', {
                clientName: clientDisplayName,
                developerName:
                  clientMetadata.developerName || t('consent.thirdParty.unknownDeveloper'),
                productName: BRANDING_NAME,
              })}
              {clientMetadata.policyUri && (
                <>
                  {' '}
                  <a
                    href={clientMetadata.policyUri}
                    rel={'noreferrer'}
                    style={{ color: cssVar.colorTextSecondary, textDecoration: 'underline' }}
                    target={'_blank'}
                  >
                    {t('consent.thirdParty.privacyPolicy')}
                  </a>
                </>
              )}
            </Text>
          )}
        </Flexbox>

        <ConsentActions>
          <form action="/oidc/consent" method="post" style={{ width: '100%' }}>
            <input name="uid" type="hidden" value={uid} />
            <input defaultValue="accept" name="consent" ref={consentInputRef} type="hidden" />
            <Flexbox gap={8}>
              {!reviewDenied && (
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
                  {t('consent.buttons.accept')}
                </Button>
              )}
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
                {t('consent.buttons.cancel')}
              </Button>
            </Flexbox>
          </form>
        </ConsentActions>
      </Flexbox>
    );
  },
);

ConsentClient.displayName = 'ConsentClient';

export default ConsentClient;
