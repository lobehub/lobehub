'use client';

import { Button, Flexbox, FluentEmoji } from '@lobehub/ui';
import { type ReactNode } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { MAX_WIDTH } from '@/const/layoutTokens';

const NotFound = memo<{
  desc?: string;
  extra?: ReactNode;
  /** Drop the "check your URL" line when the URL is known to be right (e.g. no access). */
  hideCheck?: boolean;
  hideWatermark?: boolean;
  status?: number | string;
  title?: string;
}>(({ extra, hideCheck, hideWatermark, status = 404, title, desc }) => {
  const { t } = useTranslation('error');
  return (
    <Flexbox align={'center'} justify={'center'} style={{ minHeight: '100%', width: '100%' }}>
      {!hideWatermark && (
        <h1
          style={{
            filter: 'blur(8px)',
            fontSize: `min(${MAX_WIDTH / 3}px, 50vw)`,
            fontWeight: 'bolder',
            margin: 0,
            opacity: 0.12,
            position: 'absolute',
            zIndex: 0,
          }}
        >
          {status}
        </h1>
      )}
      <FluentEmoji emoji={'👀'} size={ICON_DISPLAY_SIZE.xl} />
      <h2 style={{ fontWeight: 'bold', marginTop: '1em', textAlign: 'center' }}>
        {title || t('notFound.title')}
      </h2>
      <div style={{ lineHeight: '1.8', marginBottom: '2em', textAlign: 'center' }}>
        <div>{desc || t('notFound.desc')}</div>
        {!hideCheck && <div style={{ marginTop: '0.5em' }}>{t('notFound.check')}</div>}
      </div>
      {extra || (
        <Button variant={'primary'} onClick={() => (window.location.href = '/')}>
          {t('notFound.backHome')}
        </Button>
      )}
    </Flexbox>
  );
});

NotFound.displayName = 'NotFound';

export default NotFound;
