import { agentDisplayName } from '@lobechat/types';
import { Button, createStaticStyles, cssVar, cx, Flexbox, Icon, Text } from '@lobehub/ui';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';
import { ICON_SIZE } from '@/const/iconSize';
import BriefIcon from '@/features/DailyBrief/BriefIcon';
import BriefPriorityIcon from '@/features/DailyBrief/BriefPriorityIcon';
import { type BriefItem } from '@/features/DailyBrief/types';
import { useSelfReviewBriefView } from '@/features/DailyBrief/useSelfReviewBriefView';
import { homeType } from '@/features/Home/components/homeType';
import Time from '@/features/Home/components/Time';
import { useInterfaceDensity } from '@/styles/density';
import { densityVars } from '@/styles/densityVars';

import EarlierNews from './EarlierNews';
import NewsDetail from './NewsDetail';
import type { NewsGroup } from './splitBriefs';
import { useNewsDisclosure } from './useNewsDisclosure';

const AVATAR_SIZE = 20;
/** The leading priority glyph (BriefPriorityIcon's default size). */
const PRIORITY_SIZE = 14;
const ROW_GAP = 10;
/** How far the headline sits from the row's inline start: priority glyph, avatar, two gaps. */
const HEADLINE_INSET = PRIORITY_SIZE + AVATAR_SIZE + ROW_GAP * 2;
const ROW_PADDING_INLINE = 14;

const BARE_PADDING_INLINE = 8;
/** Past this the rail card stops being a card and starts being a page. */
const RAIL_COLLAPSED_COUNT = 6;

const styles = createStaticStyles(({ css, cssVar }) => ({
  // Line the content up under the headline, past the leading priority glyph and avatar.
  bareBody: css`
    padding-block-end: 8px;
    padding-inline: ${BARE_PADDING_INLINE + HEADLINE_INSET}px ${BARE_PADDING_INLINE}px;
  `,
  // Inside a rail card the shell is already drawn; only the hover bleed remains.
  bareList: css`
    margin-inline: -${BARE_PADDING_INLINE}px;
  `,
  bareRow: css`
    padding-block: 7px;
    padding-inline: ${BARE_PADDING_INLINE}px;
    border-radius: ${cssVar.borderRadius};
  `,
  body: css`
    padding-block-end: ${densityVars.contentGap};
    padding-inline: ${ROW_PADDING_INLINE + HEADLINE_INSET}px ${ROW_PADDING_INLINE}px;
  `,
  bodyCompact: css`
    padding-block-end: 8px;
  `,
  count: css`
    padding-block: 3px;
    padding-inline: 6px;
    border-radius: ${cssVar.borderRadiusSM};
    background: ${cssVar.colorFillTertiary};
  `,
  list: css`
    overflow: hidden;
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};
    background: ${cssVar.colorBgContainer};
  `,
  row: css`
    justify-content: flex-start;

    width: 100%;
    height: auto;
    padding-block: 11px;
    padding-inline: ${ROW_PADDING_INLINE}px;
    border: 0;

    text-align: start;

    transition: background ${cssVar.motionDurationFast};

    &:hover {
      background: ${cssVar.colorFillQuaternary};
    }
  `,
  // Compact rows (plain and bare) land on the 32px row height: 6px + 20px line + 6px.
  rowCompact: css`
    padding-block: 6px;
  `,
  section: css`
    &:not(:last-child) {
      border-block-end: 1px solid ${cssVar.colorBorderSecondary};
    }
  `,
  titleCompact: css`
    font-size: 13px;
    line-height: 20px;
  `,
}));

interface NewsItemProps {
  bare?: boolean;
  brief: BriefItem;
  /** Other briefs of the same task that day, newest first. */
  earlier: BriefItem[];
  showTime: boolean;
}

/**
 * One task's news of the day, collapsed to a single line: its latest brief, and
 * how many there were. The agent that surfaced it leads the row; opening it
 * reads it (there is nothing to decide), drops the finding's detail inline and
 * lists the earlier ones under it.
 */
const NewsItem = memo<NewsItemProps>(({ bare, brief, earlier, showTime }) => {
  const { t } = useTranslation('home');
  // Nightly self-review ideas list themselves from metadata, like proposals do.
  const selfReview = useSelfReviewBriefView(brief.metadata);
  const compact = useInterfaceDensity() === 'compact';
  const { expanded, read, toggle } = useNewsDisclosure(brief);
  const updateCount = t('inbox.news.updateCount', { count: earlier.length + 1 });

  return (
    <Flexbox className={bare ? undefined : styles.section}>
      <Button
        aria-expanded={expanded}
        className={cx(styles.row, bare && styles.bareRow, compact && styles.rowCompact)}
        variant={'ghost'}
        onClick={toggle}
      >
        <Flexbox horizontal align={'center'} gap={ROW_GAP} style={{ width: '100%' }}>
          {/* Priority leads the row, so a scan down the list reads levels first. */}
          <BriefPriorityIcon muted={read} priority={brief.priority} />
          {brief.agent?.avatar ? (
            <Avatar
              avatar={brief.agent.avatar}
              background={brief.agent.backgroundColor || cssVar.colorBgContainer}
              shape={'circle'}
              size={AVATAR_SIZE}
              // Fade the whole row once read: the leading glyph dims with the title
              // so a scanned item recedes as one, not just a lighter headline.
              style={{ flex: 'none', opacity: read ? 0.5 : 1 }}
              title={agentDisplayName(brief.agent)}
            />
          ) : (
            <BriefIcon muted={read} type={brief.type} />
          )}
          <Text
            ellipsis
            className={cx(homeType.itemTitle, compact && styles.titleCompact)}
            style={{
              color: read ? cssVar.colorTextTertiary : undefined,
              flex: 1,
              fontWeight: read ? 400 : undefined,
              minWidth: 0,
            }}
          >
            {selfReview?.title ?? brief.title}
          </Text>
          {earlier.length > 0 && (
            <span
              aria-label={updateCount}
              className={bare ? cx(homeType.badge, styles.count) : homeType.meta}
              style={{ flex: 'none' }}
              title={updateCount}
            >
              {/* The rail is narrow: the words would cost the title its last ones. */}
              {bare ? earlier.length + 1 : updateCount}
            </span>
          )}
          {showTime && <Time date={brief.createdAt} />}
          <Icon
            color={cssVar.colorTextQuaternary}
            icon={expanded ? ChevronDownIcon : ChevronRightIcon}
            size={ICON_SIZE.sm}
          />
        </Flexbox>
      </Button>

      {expanded && (
        <Flexbox
          className={bare ? styles.bareBody : cx(styles.body, compact && styles.bodyCompact)}
          gap={8}
        >
          <NewsDetail brief={brief} />
          {earlier.length > 0 && <EarlierNews news={earlier} />}
        </Flexbox>
      )}
    </Flexbox>
  );
});

interface NewsListProps {
  /** Rendered inside a rail card, which already draws the shell. */
  bare?: boolean;
  /** One row each, see `groupNewsByTask`. */
  groups: NewsGroup[];
  /** Relative time is useful within today's feed, but redundant under a dated historical heading. */
  showTime: boolean;
}

/**
 * Non-actionable briefs: the agent found something worth knowing or completed a
 * recurring run, but there is nothing to decide. One line per task — the detail
 * and the task's earlier briefs live behind the click.
 */
const NewsList = memo<NewsListProps>(({ bare, groups, showTime }) => {
  const { t } = useTranslation('home');
  const [expanded, setExpanded] = useState(false);
  const compact = useInterfaceDensity() === 'compact';

  if (groups.length === 0) return null;

  // In the rail a long feed would push every card below it off screen, so the
  // card stays a card and the tail is one click away.
  const collapsed = bare && !expanded && groups.length > RAIL_COLLAPSED_COUNT;
  const shown = collapsed ? groups.slice(0, RAIL_COLLAPSED_COUNT) : groups;

  return (
    <Flexbox className={bare ? styles.bareList : styles.list}>
      {shown.map(({ brief, earlier, key }) => (
        <NewsItem bare={bare} brief={brief} earlier={earlier} key={key} showTime={showTime} />
      ))}
      {collapsed && (
        <Button
          variant={'ghost'}
          className={cx(
            styles.row,
            styles.bareRow,
            compact && styles.rowCompact,
            homeType.supporting,
          )}
          onClick={() => setExpanded(true)}
        >
          {t('inbox.news.showAll', { count: groups.length })}
        </Button>
      )}
    </Flexbox>
  );
});

export default NewsList;
