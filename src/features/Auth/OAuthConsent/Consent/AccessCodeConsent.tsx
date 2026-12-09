'use client';

import { Block, Button, Flexbox, Input, Text } from '@lobehub/ui';
import { memo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { useBusinessClientAccessOffer } from '@/business/client/hooks/useBusinessClientAccessOffer';
import AuthCard from '@/features/AuthCard';
import type { OidcClientMetadata } from '@/types/oidc';

import OAuthApplicationLogo from '../OAuthApplicationLogo';
import SignedInAccount from '../SignedInAccount';
import SwitchAccountForm from '../SwitchAccountForm';
import { accessCodeErrorOf } from './accessCodeView';

interface AccessCodeConsentProps {
  clientId: string;
  clientMetadata: OidcClientMetadata;
  uid: string;
}

const ERROR_ID = 'oauth-access-code-error';

/**
 * Shown instead of the consent screen when the deployment gates the client and the user has no
 * access yet. Submitting a code re-runs consent; a rejected code comes back with its reason.
 * The signed-in account is shown, since an account that already has access needs no code. When the
 * deployment offers another way in (such as a plan upgrade), the page leads with it and the code
 * becomes a compact alternative below.
 */
const AccessCodeConsent = memo<AccessCodeConsentProps>(({ clientId, clientMetadata, uid }) => {
  const { t } = useTranslation('oauth');
  const [searchParams] = useSearchParams();
  const submittedError = accessCodeErrorOf(searchParams.get('accessError'));

  const [code, setCode] = useState('');
  // The error belongs to the rejected code; editing the field starts a new attempt.
  const [edited, setEdited] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSwitching, setIsSwitching] = useState(false);
  const consentInputRef = useRef<HTMLInputElement>(null);

  const error = edited ? undefined : submittedError;
  const isBusy = isLoading || isSwitching;
  const clientDisplayName = clientMetadata?.clientName || clientId;
  const offer = useBusinessClientAccessOffer(clientId);

  const codeInput = (
    <Input
      aria-describedby={error ? ERROR_ID : undefined}
      aria-invalid={!!error}
      aria-label={t('consent.accessCode.placeholder')}
      autoFocus={!offer}
      data-testid="oauth-access-code"
      name="accessCode"
      placeholder={t('consent.accessCode.placeholder')}
      size={'large'}
      style={offer ? { flex: 1, minWidth: 0 } : undefined}
      value={code}
      onChange={(event) => {
        setCode(event.target.value);
        setEdited(true);
      }}
    />
  );
  const errorText = error && (
    <Text id={ERROR_ID} role={'alert'} type={'danger'}>
      {t(`consent.accessCode.error.${error}`)}
    </Text>
  );
  const submitButton = (
    <Button
      block={!offer}
      data-testid="oauth-access-code-submit"
      disabled={!code.trim() || isSwitching}
      htmlType="submit"
      loading={isLoading}
      size={'large'}
      variant={offer ? undefined : 'primary'}
      onClick={() => {
        if (consentInputRef.current) consentInputRef.current.value = 'accept';
      }}
    >
      {t('consent.accessCode.submit')}
    </Button>
  );

  const footer = (
    <Flexbox gap={12} width={'100%'}>
      <form
        action="/oidc/consent"
        method="post"
        style={{ width: '100%' }}
        onSubmit={(event) => {
          if (isBusy) {
            event.preventDefault();
            return;
          }
          if (consentInputRef.current?.value === 'accept' && !code.trim()) {
            event.preventDefault();
            return;
          }
          setIsLoading(true);
        }}
      >
        <input name="uid" type="hidden" value={uid} />
        <input defaultValue="accept" name="consent" ref={consentInputRef} type="hidden" />
        <Flexbox gap={12}>
          {offer ? (
            // The code is the alternative to the offer: one compact row under it.
            <Block gap={12} padding={16} variant={'outlined'}>
              <Text weight={500}>{t('consent.accessCode.or')}</Text>
              <Flexbox horizontal gap={8}>
                {codeInput}
                {submitButton}
              </Flexbox>
              {errorText}
            </Block>
          ) : (
            <>
              {codeInput}
              {errorText}
              {submitButton}
            </>
          )}
          {offer && <SignedInAccount />}
          <Button
            block
            data-testid="oauth-consent-deny"
            disabled={isBusy}
            htmlType="submit"
            size={'large'}
            variant={offer ? 'text' : undefined}
            onClick={() => {
              if (consentInputRef.current) consentInputRef.current.value = 'deny';
            }}
          >
            {t('consent.buttons.deny')}
          </Button>
        </Flexbox>
      </form>
      <SwitchAccountForm
        clientId={clientId}
        disabled={isLoading}
        loading={isSwitching}
        uid={uid}
        onSubmit={() => {
          if (isBusy) return false;
          setIsSwitching(true);
        }}
      />
    </Flexbox>
  );

  return (
    <Flexbox gap={16} width={offer ? 'min(100%,600px)' : 'min(100%,400px)'}>
      <OAuthApplicationLogo
        clientDisplayName={clientDisplayName}
        isFirstParty={clientMetadata.isFirstParty}
        logoUrl={clientMetadata.logo}
      />
      <AuthCard
        centered
        footer={footer}
        title={offer?.title ?? t('consent.accessCode.title')}
        width={offer ? '100%' : undefined}
        subtitle={
          offer ? undefined : t('consent.accessCode.description', { clientName: clientDisplayName })
        }
      >
        {offer ? offer.content : <SignedInAccount />}
      </AuthCard>
    </Flexbox>
  );
});

AccessCodeConsent.displayName = 'AccessCodeConsent';

export default AccessCodeConsent;
