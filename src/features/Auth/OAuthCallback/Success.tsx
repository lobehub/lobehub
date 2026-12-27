'use client';

import { FluentEmoji, Result, Text } from '@lobehub/ui';
import React, { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import {
  LOBEHUB_SKILL_ACCOUNT_FAILURE_MESSAGE,
  LOBEHUB_SKILL_ACCOUNT_SUCCESS_MESSAGE,
  LOBEHUB_SKILL_AUTH_SUCCESS_MESSAGE,
} from '@/const/skillConnection';

import { resultStyles } from '../resultStyles';
import FailedPage from './Error';

const SuccessPage = memo(() => {
  const { t } = useTranslation('oauth');
  const [searchParams] = useSearchParams();
  const [countdown, setCountdown] = useState(3);
  // Market returns here either way, and says how it went
  const failed = searchParams.get('oauth') === 'error';

  useEffect(() => {
    // Check if this is a LobeHub Skill OAuth callback
    const provider = searchParams.get('provider');

    if (provider && window.opener) {
      const accountMessage = failed
        ? LOBEHUB_SKILL_ACCOUNT_FAILURE_MESSAGE
        : LOBEHUB_SKILL_ACCOUNT_SUCCESS_MESSAGE;
      // Notify parent window that the OAuth ended; a first connection reads the
      // provider's status then, whichever way it went
      window.opener.postMessage(
        {
          provider,
          type:
            searchParams.get('flow') === 'account'
              ? accountMessage
              : LOBEHUB_SKILL_AUTH_SUCCESS_MESSAGE,
        },
        window.location.origin,
      );

      // Leave the reason on screen
      if (failed) return;

      // Start countdown and close window after 3 seconds
      let timeLeft = 3;
      setCountdown(timeLeft);

      const countdownTimer = setInterval(() => {
        timeLeft -= 1;
        setCountdown(timeLeft);

        if (timeLeft <= 0) {
          clearInterval(countdownTimer);
          window.close();
        }
      }, 1000);

      return () => clearInterval(countdownTimer);
    }
  }, [failed, searchParams]);

  if (failed) return <FailedPage />;

  const provider = searchParams.get('provider');

  return (
    <Result
      className={resultStyles.fullWidthSubTitle}
      icon={<FluentEmoji emoji={'✅'} size={ICON_DISPLAY_SIZE.xxxl} type={'anim'} />}
      status="success"
      subTitle={
        <Text align="center" as="span" fontSize={16} style={{ display: 'block' }} type="secondary">
          {provider
            ? t('success.subTitleWithCountdown', {
                countdown,
                defaultValue: `You may close this page. Auto-closing in ${countdown}s...`,
              })
            : t('success.subTitle')}
        </Text>
      }
      title={
        <Text fontSize={32} weight={'bold'}>
          {t('success.title')}
        </Text>
      }
    />
  );
});

SuccessPage.displayName = 'SuccessPage';

export default SuccessPage;
