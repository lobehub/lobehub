'use client';

import { Button, Flexbox, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import Loading from '@/components/Loading/BrandTextLoading';
import { useSession } from '@/libs/better-auth/auth-client';
import { useClientDataSWR } from '@/libs/swr';
import { credsInputRequestService } from '@/services/credsInputRequest';

import CredsRequestForm from './CredsRequestForm';

const styles = stylex.create({
  card: { maxWidth: 480, width: '100%' },
});

const cardClassName = stylex.props(styles.card).className;

const Heading = memo<{ subtitle?: string; title: string }>(({ subtitle, title }) => (
  <Flexbox align={'center'} gap={12}>
    <Text
      align={'center'}
      as={'h1'}
      style={{ fontSize: 24, fontWeight: 700, lineHeight: 1.3, margin: 0 }}
    >
      {title}
    </Text>
    {subtitle && (
      <Text align={'center'} style={{ fontSize: 15, lineHeight: 1.5 }} type={'secondary'}>
        {subtitle}
      </Text>
    )}
  </Flexbox>
));
Heading.displayName = 'CredsInputRequestHeading';

const StatusCard = memo<{ action?: ReactNode; subtitle: string; title: string }>(
  ({ action, subtitle, title }) => (
    <Flexbox align={'center'} className={cardClassName} gap={24}>
      <Heading subtitle={subtitle} title={title} />
      {action}
    </Flexbox>
  ),
);
StatusCard.displayName = 'CredsInputRequestStatusCard';

/**
 * Secure credential form opened from a link an agent sent in an IM chat
 * (`requestCredsInputLink`), where the in-app form cannot be shown. The
 * person signs in, enters the values, and they are saved encrypted straight
 * to the credential store the agent's run reads; the agent never sees them.
 */
const CredsInputRequestPage = memo(() => {
  const { t } = useTranslation('tool');
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const { data: session, isPending: sessionPending } = useSession();
  const isSignedIn = !!session?.user;

  // What happened on this page; the request itself only learns of a save.
  const [outcome, setOutcome] = useState<'dismissed' | 'saved'>();

  const {
    data: lookup,
    error,
    isLoading,
    mutate,
  } = useClientDataSWR(
    token && isSignedIn ? ['credsInputRequest:get', token] : null,
    () => credsInputRequestService.get(token),
    { revalidateOnFocus: false },
  );

  const handleSaved = useCallback(() => setOutcome('saved'), []);
  const handleCancel = useCallback(() => setOutcome('dismissed'), []);

  if (!token) {
    return (
      <StatusCard
        subtitle={t('credsInput.link.missingToken')}
        title={t('credsInput.link.invalidTitle')}
      />
    );
  }

  if (sessionPending || (isSignedIn && isLoading)) {
    return <Loading debugId="CredsInputRequest" />;
  }

  if (!isSignedIn) {
    const signInUrl = `/signin?callbackUrl=${encodeURIComponent(
      `/creds-request?${searchParams.toString()}`,
    )}`;
    return (
      <StatusCard
        subtitle={t('credsInput.link.signIn.desc')}
        title={t('credsInput.link.title')}
        action={
          <Button block href={signInUrl} size={'large'} variant={'primary'}>
            {t('credsInput.link.signIn.action')}
          </Button>
        }
      />
    );
  }

  if (outcome === 'saved' || lookup?.status === 'submitted') {
    return (
      <StatusCard
        subtitle={t('credsInput.link.submitted.desc')}
        title={t('credsInput.link.submitted.title')}
      />
    );
  }

  if (outcome === 'dismissed') {
    return (
      <StatusCard
        subtitle={t('credsInput.link.dismissed.desc')}
        title={t('credsInput.link.dismissed.title')}
        action={
          <Button onClick={() => setOutcome(undefined)}>
            {t('credsInput.link.dismissed.action')}
          </Button>
        }
      />
    );
  }

  if (error || !lookup) {
    return (
      <StatusCard
        action={<Button onClick={() => mutate()}>{t('credsInput.link.loadFailed.action')}</Button>}
        subtitle={t('credsInput.link.loadFailed.desc')}
        title={t('credsInput.link.loadFailed.title')}
      />
    );
  }

  if (lookup.status === 'expired') {
    return (
      <StatusCard
        subtitle={t('credsInput.link.expired.desc')}
        title={t('credsInput.link.expired.title')}
      />
    );
  }

  if (lookup.status === 'forbidden') {
    return (
      <StatusCard
        title={t('credsInput.link.forbidden.title')}
        subtitle={t('credsInput.link.forbidden.desc', {
          account: session?.user?.email ?? session?.user?.name ?? '',
        })}
      />
    );
  }

  return (
    <Flexbox className={cardClassName} gap={24}>
      <Heading subtitle={t('credsInput.link.desc')} title={t('credsInput.link.title')} />
      <CredsRequestForm
        request={lookup.request}
        token={token}
        onCancel={handleCancel}
        onSaved={handleSaved}
      />
    </Flexbox>
  );
});

CredsInputRequestPage.displayName = 'CredsInputRequestPage';

export default CredsInputRequestPage;
