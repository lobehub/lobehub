'use client';

import { ActionIcon, Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AlertTriangleIcon, InfoIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useBusinessDocumentCountLimit } from '@/business/client/hooks/useBusinessDocumentCountLimit';

import { resolveDocumentCountLimitNotice } from './documentCountLimitNotice';

const styles = stylex.create({
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    marginBlock: '4px',
    marginInline: '4px',
    paddingBlock: '8px',
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderRadius: cssVar.borderRadius,
  },
  description: {
    fontSize: '12px',
    lineHeight: 1.45,
    color: cssVar.colorTextSecondary,
  },
  iconNear: {
    display: 'inline-flex',
    flexShrink: 0,
    fontSize: '12px',
    color: cssVar.colorInfo,
  },
  iconReached: {
    display: 'inline-flex',
    flexShrink: 0,
    fontSize: '12px',
    color: cssVar.colorWarning,
  },
  near: {
    borderColor: cssVar.colorFillSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  reached: {
    borderColor: cssVar.colorWarningBorder,
    backgroundColor: cssVar.colorWarningBg,
  },
  title: {
    flex: '1',
    minWidth: 0,
    fontSize: '12px',
    fontWeight: 500,
    lineHeight: 1.4,
    color: cssVar.colorText,
  },
});

/**
 * Compact sidebar notice shown when the user approaches (>= 80%) or reaches
 * their plan's authored document count limit.
 */
export const DocumentCountLimitBanner = () => {
  const { t, i18n } = useTranslation('file');
  const { action, limit, used } = useBusinessDocumentCountLimit();
  const [dismissedNear, setDismissedNear] = useState(false);

  const notice = resolveDocumentCountLimitNotice({ limit, used });
  if (!notice) return null;
  if (notice.kind === 'near' && dismissedNear) return null;

  const format = new Intl.NumberFormat(i18n.language);
  const values = {
    limit: format.format(notice.limit),
    used: format.format(notice.used),
  };
  const isReached = notice.kind === 'reached';

  return (
    <div {...stylex.props(styles.card, isReached ? styles.reached : styles.near)}>
      <Flexbox horizontal align={'center'} gap={6}>
        <span {...stylex.props(isReached ? styles.iconReached : styles.iconNear)}>
          <Icon icon={isReached ? AlertTriangleIcon : InfoIcon} />
        </span>
        <span {...stylex.props(styles.title)}>
          {t(isReached ? 'docs.countLimit.reachedTitle' : 'docs.countLimit.nearTitle', values)}
        </span>
        {!isReached && (
          <ActionIcon
            aria-label={t('docs.countLimit.dismiss')}
            icon={XIcon}
            size={'small'}
            onClick={() => setDismissedNear(true)}
          />
        )}
      </Flexbox>
      {isReached && (
        <div {...stylex.props(styles.description)}>{t('docs.countLimit.reachedDescription')}</div>
      )}
      {action && <Flexbox horizontal>{action}</Flexbox>}
    </div>
  );
};
