'use client';

import { type FlexboxProps } from '@lobehub/ui';
import { Badge, Flexbox, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { isUndefined } from 'es-toolkit/compat';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import SkeletonBar from '@/components/Skeleton/Bar';
import { useServerConfigStore } from '@/store/serverConfig';
import { statsActions, statsSelectors, useStatsStore } from '@/store/stats';
import { densityTokens } from '@/styles/density.stylex';
import { formatShortenNumber } from '@/utils/format';

const styles = stylex.create({
  card: {
    paddingBlock: '6px',
    paddingInline: '8px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: { 'default': cssVar.colorFillTertiary, ':hover': cssVar.colorFillSecondary },
    backgroundImage: 'none',
  },
  count: {
    fontSize: densityTokens['--lobe-density-page-title-font-size'],
    fontWeight: 'bold',
    lineHeight: 1.2,
  },
  title: {
    fontSize: '12px',
    lineHeight: 1.2,
    color: cssVar.colorTextDescription,
  },
});

const DataStatistics = memo<Omit<FlexboxProps, 'children'>>(({ style, ...rest }) => {
  const mobile = useServerConfigStore((s) => s.isMobile);
  statsActions.useFetchCount('agents');
  statsActions.useFetchCount('topics');
  statsActions.useFetchCount('messages');
  const agents = useStatsStore(statsSelectors.count('agents'))?.count;
  const topics = useStatsStore(statsSelectors.count('topics'))?.count;
  const { count: messages, today: messagesToday } =
    useStatsStore(statsSelectors.count('messages')) ?? {};

  const { t } = useTranslation('common');

  const loading = <SkeletonBar height={20} width={40} />;

  const items = [
    {
      count: isUndefined(agents) ? loading : agents,
      key: 'sessions',
      title: t('dataStatistics.sessions'),
    },
    {
      count: isUndefined(topics) ? loading : topics,
      key: 'topics',
      title: t('dataStatistics.topics'),
    },
    {
      count: isUndefined(messages) ? loading : messages,
      countToady: messagesToday,
      key: 'messages',
      title: t('dataStatistics.messages'),
    },
  ];

  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={4}
      paddingInline={8}
      style={{ marginBottom: 8, ...style }}
      width={'100%'}
      {...rest}
    >
      {items.map((item) => {
        if (item.key === 'messages') {
          const showBadge = Boolean(item.countToady && item.countToady > 0);
          return (
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(styles.card).className}
              flex={showBadge && !mobile ? 2 : 1}
              gap={4}
              justify={'space-between'}
              key={item.key}
            >
              <Flexbox gap={2}>
                <div {...stylex.props(styles.count)}>{formatShortenNumber(item.count)}</div>
                <div {...stylex.props(styles.title)}>{item.title}</div>
              </Flexbox>
              {showBadge && (
                <Tooltip title={t('dataStatistics.today')}>
                  <Badge
                    count={`+${item.countToady}`}
                    style={{
                      background: cssVar.colorSuccess,
                      color: cssVar.colorSuccessBg,
                      cursor: 'pointer',
                    }}
                  />
                </Tooltip>
              )}
            </Flexbox>
          );
        }

        return (
          <Flexbox className={stylex.props(styles.card).className} flex={1} gap={2} key={item.key}>
            <Flexbox horizontal>
              <div {...stylex.props(styles.count)}>{formatShortenNumber(item.count)}</div>
            </Flexbox>
            <div {...stylex.props(styles.title)}>{item.title}</div>
          </Flexbox>
        );
      })}
    </Flexbox>
  );
});

export default DataStatistics;
