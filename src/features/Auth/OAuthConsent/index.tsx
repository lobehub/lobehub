'use client';

import type { ReactNode } from 'react';
import { memo } from 'react';
import { useParams } from 'react-router';

import NotFound from '@/components/404';

import OAuthGuard from '../OAuthGuard';
import ClientError from './ClientError';
import Consent from './Consent';
import InteractionDetailsSkeleton from './InteractionDetailsSkeleton';
import Login from './Login';
import { InteractionDetailsError, useInteractionDetails } from './useInteractionDetails';

const renderError = (error: unknown): ReactNode => {
  if (error instanceof InteractionDetailsError) {
    if (error.status === 404) return <NotFound />;

    if (error.status === 409)
      return (
        <ClientError
          error={{
            messageKey: 'consent.error.unsupportedInteraction.message',
            titleKey: 'consent.error.unsupportedInteraction.title',
            values: { promptName: error.promptName || '' },
          }}
        />
      );

    if (error.status === 400)
      return (
        <ClientError
          error={{
            kind: 'expired',
            messageKey: 'consent.error.sessionInvalid.message',
            titleKey: 'consent.error.sessionInvalid.title',
          }}
        />
      );

    return (
      <ClientError
        error={{
          messageKey: 'consent.error.unknown.message',
          titleKey: 'consent.error.title',
        }}
      />
    );
  }

  const message = error instanceof Error ? error.message : undefined;

  return (
    <ClientError
      error={{
        message,
        messageKey: message ? undefined : 'consent.error.unknown.message',
        titleKey: 'consent.error.title',
      }}
    />
  );
};

const InteractionContent = memo(() => {
  const { uid } = useParams<{ uid: string }>();
  const { data, error, isLoading } = useInteractionDetails(uid);

  if (!uid) return <NotFound />;
  if (error) return renderError(error);
  if (isLoading || !data) return <InteractionDetailsSkeleton />;

  if (data.prompt === 'login')
    return (
      <Login
        clientId={data.clientId}
        clientMetadata={data.clientMetadata}
        redirectUri={data.redirectUri}
        uid={data.uid}
      />
    );

  return (
    <Consent
      acceptanceReview={data.acceptanceReview}
      clientAccess={data.clientAccess}
      clientId={data.clientId}
      clientMetadata={data.clientMetadata}
      redirectUri={data.redirectUri}
      scopes={data.scopes}
      signInConfirmed={data.signInConfirmed}
      uid={data.uid}
    />
  );
});

InteractionContent.displayName = 'OAuthInteractionContent';

const OAuthConsent = () => (
  <OAuthGuard>
    <InteractionContent />
  </OAuthGuard>
);

export default OAuthConsent;
