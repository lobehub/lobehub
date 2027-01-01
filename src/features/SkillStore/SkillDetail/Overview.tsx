'use client';

import { Flexbox, Icon, Text, Typography } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ExternalLink } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { sx } from '@/styles/sx';

import { useDetailContext } from './DetailContext';
import { styles } from './styles';

const Overview = memo(() => {
  const { t } = useTranslation(['plugin']);
  const { author, authorUrl, localizedReadme } = useDetailContext();

  const handleAuthorClick = () => {
    if (authorUrl) {
      window.open(authorUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <Flexbox gap={20}>
      {/* Introduction */}
      <Typography className={stylex.props(styles.introduction).className}>
        {localizedReadme}
      </Typography>

      {/* Developed by */}
      <Flexbox gap={8}>
        <Flexbox horizontal align="center" gap={4}>
          <span {...stylex.props(styles.sectionTitle)}>{t('skillDetail.developedBy')}</span>
          <span
            {...sx(styles.authorLink, { cursor: authorUrl ? 'pointer' : 'default' })}
            onClick={handleAuthorClick}
          >
            {author}
            {authorUrl && <Icon icon={ExternalLink} />}
          </span>
        </Flexbox>
        <Text className={stylex.props(styles.trustWarning).className} type="secondary">
          {t('skillDetail.trustWarning')}
        </Text>
      </Flexbox>

      {/* Details */}
      <Flexbox gap={12}>
        <span {...stylex.props(styles.sectionTitle)}>{t('skillDetail.details')}</span>
        <Flexbox horizontal gap={16}>
          <div {...stylex.props(styles.detailItem)}>
            <span {...stylex.props(styles.detailLabel)}>{t('skillDetail.author')}</span>
            <span
              {...sx(styles.authorLink, { cursor: authorUrl ? 'pointer' : 'default' })}
              onClick={handleAuthorClick}
            >
              {author}
              {authorUrl && <Icon icon={ExternalLink} />}
            </span>
          </div>
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
});

export default Overview;
