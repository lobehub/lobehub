'use client';

// Highlighter is intentionally avoided: it pulls every shiki grammar (~10 MB) into the auth bundle
import { Block, Button, Flexbox, FluentEmoji, Result, Text } from '@lobehub/ui';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { LOBEHUB_SKILL_ACCOUNT_FAILURE_MESSAGE } from '@/const/skillConnection';

const FailedPage = () => {
  const { t } = useTranslation('oauth');
  const [searchParams] = useSearchParams();

  const reason = searchParams.get('reason') ?? searchParams.get('error');
  const errorMessage = searchParams.get('errorMessage');

  // A sign-in can also be refused before it gets back to the success page. Only a
  // page adding an account listens for this, and only to the window it opened.
  useEffect(() => {
    window.opener?.postMessage(
      { type: LOBEHUB_SKILL_ACCOUNT_FAILURE_MESSAGE },
      window.location.origin,
    );
  }, []);

  return (
    <Result
      icon={<FluentEmoji emoji={'🥵'} size={ICON_DISPLAY_SIZE.xxxl} type={'anim'} />}
      status="error"
      extra={
        <a href="/">
          <Button block size={'large'} style={{ minWidth: 240 }}>
            {t('error.backToHome')}
          </Button>
        </a>
      }
      subTitle={
        <Flexbox gap={8}>
          <Text fontSize={16} type="secondary">
            {t('error.desc', {
              reason: t(`error.reason.${reason}` as any, { defaultValue: reason ?? '' }),
            })}
          </Text>
          {!!errorMessage && (
            <Block padding={12} style={{ maxHeight: 240, overflowY: 'auto' }} variant={'filled'}>
              <pre
                style={{
                  fontFamily: 'monospace',
                  margin: 0,
                  overflowX: 'auto',
                  textAlign: 'start',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                }}
              >
                {errorMessage}
              </pre>
            </Block>
          )}
        </Flexbox>
      }
      title={
        <Text fontSize={32} weight={'bold'}>
          {t('error.title')}
        </Text>
      }
    />
  );
};

export default FailedPage;
