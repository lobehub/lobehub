'use client';

// Highlighter is intentionally avoided: it pulls every shiki grammar (~10 MB) into the auth bundle
import { Block, Button, Flexbox, FluentEmoji, Result, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';

const FailedPage = () => {
  const { t } = useTranslation('oauth');
  const [searchParams] = useSearchParams();

  const reason = searchParams.get('reason');
  const errorMessage = searchParams.get('errorMessage');
  /** The user clicked Cancel on the consent page: not a failure, just a sign-in to retry. */
  const cancelled = reason === 'access_denied';

  return (
    <Result
      status={cancelled ? 'info' : 'error'}
      extra={
        <a href="/">
          <Button block size={'large'} style={{ minWidth: 240 }}>
            {t('error.backToHome')}
          </Button>
        </a>
      }
      icon={
        <FluentEmoji emoji={cancelled ? '👋' : '🥵'} size={ICON_DISPLAY_SIZE.xxxl} type={'anim'} />
      }
      subTitle={
        <Flexbox gap={8}>
          <Text fontSize={16} type="secondary">
            {cancelled
              ? t('error.cancelled.desc')
              : t('error.desc', {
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
          {cancelled ? t('error.cancelled.title') : t('error.title')}
        </Text>
      }
    />
  );
};

export default FailedPage;
