import { Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { type BriefItem } from '@/features/DailyBrief/types';
import { homeType } from '@/features/Home/components/homeType';
import { sx } from '@/styles/sx';

import NewsDetail from './NewsDetail';
import { useNewsDisclosure } from './useNewsDisclosure';

const styles = stylex.create({
  detail: {
    paddingBlock: 4,
  },
  row: {
    alignItems: 'center',
    appearance: 'none',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillQuaternary },
    borderRadius: cssVar.borderRadiusSM,
    borderStyle: 'none',
    borderWidth: 0,
    cursor: 'pointer',
    display: 'flex',
    font: 'inherit',
    gap: 8,
    marginInline: -6,
    paddingBlock: 3,
    paddingInline: 6,
    textAlign: 'start',
  },
  time: {
    flexShrink: 0,
    fontVariantNumeric: 'tabular-nums',
  },
  title: {
    color: cssVar.colorTextSecondary,
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  titleRead: {
    color: cssVar.colorTextTertiary,
  },
});

const EarlierNewsItem = memo<{ brief: BriefItem }>(({ brief }) => {
  const { expanded, read, toggle } = useNewsDisclosure(brief);

  return (
    <Flexbox>
      <button
        aria-expanded={expanded}
        type={'button'}
        {...stylex.props(styles.row)}
        onClick={toggle}
      >
        {/* Clock time, not "3 hours ago": these rows are a day's timeline. */}
        <span {...sx(homeType.meta, styles.time)}>{dayjs(brief.createdAt).format('HH:mm')}</span>
        <span {...sx(homeType.supporting, styles.title, read && styles.titleRead)}>
          {brief.title}
        </span>
        <Icon
          color={cssVar.colorTextQuaternary}
          icon={expanded ? ChevronDownIcon : ChevronRightIcon}
          size={ICON_SIZE.sm}
        />
      </button>
      {expanded && (
        <Flexbox gap={8} {...stylex.props(styles.detail)}>
          <NewsDetail brief={brief} />
        </Flexbox>
      )}
    </Flexbox>
  );
});

EarlierNewsItem.displayName = 'EarlierNewsItem';

/** The task's other briefs of the day, newest first, each one opening in place. */
const EarlierNews = memo<{ news: BriefItem[] }>(({ news }) => {
  const { t } = useTranslation('home');

  return (
    <Flexbox gap={2}>
      <span {...stylex.props(homeType.sectionLabel)}>{t('inbox.news.earlierUpdates')}</span>
      {news.map((brief) => (
        <EarlierNewsItem brief={brief} key={brief.id} />
      ))}
    </Flexbox>
  );
});

EarlierNews.displayName = 'EarlierNews';

export default EarlierNews;
