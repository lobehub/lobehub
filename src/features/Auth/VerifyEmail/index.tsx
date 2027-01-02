'use client';

import { Button, Flexbox } from '@lobehub/ui';
import { ChevronLeftIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';

import AuthCard from '@/features/AuthCard';

import { VerifyEmailContent } from './VerifyEmailContent';

const VerifyEmailPage = () => {
  const { t } = useTranslation('auth');
  const [searchParams] = useSearchParams();
  const email = searchParams.get('email');
  const callbackUrl = searchParams.get('callbackUrl') || '/';
  const signInQuery = new URLSearchParams({ ...(email && { email }), callbackUrl });
  const signUpQuery = new URLSearchParams({ callbackUrl });

  return (
    <AuthCard
      title={t('betterAuth.verifyEmail.title')}
      footer={
        <Flexbox gap={8}>
          <Link to={`/signup?${signUpQuery.toString()}`}>
            <Button block size={'large'} variant={'text'}>
              {t('betterAuth.verifyEmail.changeEmail')}
            </Button>
          </Link>
          <Link to={`/signin?${signInQuery.toString()}`}>
            <Button block icon={ChevronLeftIcon} size={'large'}>
              {t('betterAuth.verifyEmail.backToSignIn')}
            </Button>
          </Link>
        </Flexbox>
      }
      subtitle={
        // Sign-in by username lands here with the username, not the account's email
        email && !email.includes('@')
          ? t('betterAuth.verifyEmail.descriptionForUsername', { username: email })
          : t('betterAuth.verifyEmail.description', { email: email || '@' })
      }
    >
      <VerifyEmailContent callbackUrl={callbackUrl} email={email} />
    </AuthCard>
  );
};

export default VerifyEmailPage;
