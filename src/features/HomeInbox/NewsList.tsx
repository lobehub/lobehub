import { agentDisplayName } from '@lobechat/types';
import { Button, createStaticStyles, cssVar, cx, Flexbox, Icon, Text } from '@lobehub/ui';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { lazy, memo, Suspense, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';
import { ICON_SIZE } from '@/const/iconSize';
import BriefCardArtifacts from '@/features/DailyBrief/BriefCardArtifacts';
import BriefIcon from '@/features/DailyBrief/BriefIcon';
import BriefPriorityIcon from '@/features/DailyBrief/BriefPriorityIcon';
import SelfReviewBriefDetails from '@/features/DailyBrief/SelfReviewBriefDetails';
import { type BriefItem } from '@/features/DailyBrief/types';
import { useSelfReviewBriefView } from '@/features/DailyBrief/useSelfReviewBriefView';
import { homeType } from '@/features/Home/components/homeType';
import Time from '@/features/Home/components/Time';
import { useBriefStore } from '@/store/brief';
import { useInterfaceDensity } from '@/styles/density';
import { densityVars } from '@/styles/densityVars';

import NewsChatActions from './NewsChatActions';

const Markdown = lazy(() => import('@lobehub/ui/es/Markdown/index'));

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
  showTime: boolean;
}

/**
 * One non-actionable brief, collapsed to a single line. The agent that surfaced
 * it leads the row; opening it reads it (there is nothing to decide) and drops
 * the finding's detail inline.
 */
const NewsItem = memo<NewsItemProps>(({ bare, brief, showTime }) => {
  const markBriefRead = useBriefStore((s) => s.markBriefRead);
  // Nightly self-review ideas list themselves from metadata, like proposals do.
  const selfReview = useSelfReviewBriefView(brief.metadata);
  const compact = useInterfaceDensity() === 'compact';

  const [expanded, setExpanded] = useState(false);
  const [localRead, setLocalRead] = useState(false);
  // Derived, not snapshotted: the day digest keeps resolved briefs in the list,
  // and a bulk mark-all-read updates them through an SWR revalidation — a
  // useState seeded from the first render would never pick that up.
  const read = localRead || Boolean(brief.readAt) || Boolean(brief.resolvedAt);

  const toggle = useCallback(() => {
    setExpanded((prev) => {
      if (!prev && !read) {
        setLocalRead(true);
        void markBriefRead(brief.id);
      }
      return !prev;
    });
  }, [brief.id, markBriefRead, read]);

  // Only a run-owned brief (it names both an agent and a topic) has a thread to
  // go back to: "View chat" reopens the conversation the agent worked in, and
  // "Continue chat" opens the same thread with the reply composer hot. A brief
  // without a topic stays a pure information row.
  const agentId = brief.agentId ?? brief.agent?.id;
  const topicId = brief.topicId;
  const hasTopicChat = Boolean(agentId && topicId);

  return (
    <Flexbox className={bare ? undefined : styles.section}>
      <Button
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
          {showTime && <Time date={brief.createdAt} />}
          <Icon
            color={cssVar.colorTextQuaternary}
            icon={expanded ? ChevronDownIcon : ChevronRightIcon}
            size={ICON_SIZE.sm}
          />
        </Flexbox>
      </Button>

      {expanded && (brief.summary || brief.artifacts || hasTopicChat) && (
        <Flexbox
          className={bare ? styles.bareBody : cx(styles.body, compact && styles.bodyCompact)}
          gap={8}
        >
          {selfReview ? (
            <SelfReviewBriefDetails content={selfReview.content} details={selfReview.details} />
          ) : (
            brief.summary && (
              <Suspense fallback={null}>
                <Markdown style={{ overflow: 'unset' }} variant={'chat'}>
                  {brief.summary}
                </Markdown>
              </Suspense>
            )
          )}
          <BriefCardArtifacts agentId={agentId} artifacts={brief.artifacts} />
          {agentId && topicId && (
            <NewsChatActions
              agentId={agentId}
              taskId={brief.taskId}
              title={brief.taskName ?? brief.title}
              topicId={topicId}
            />
          )}
        </Flexbox>
      )}
    </Flexbox>
  );
});

interface NewsListProps {
  /** Rendered inside a rail card, which already draws the shell. */
  bare?: boolean;
  news: BriefItem[];
  /** Relative time is useful within today's feed, but redundant under a dated historical heading. */
  showTime: boolean;
}

/**
 * Non-actionable briefs: the agent found something worth knowing or completed a
 * recurring run, but there is nothing to decide. One line each — the detail
 * lives behind the click, so a week of findings still fits on screen.
 */
const NewsList = memo<NewsListProps>(({ bare, news, showTime }) => {
  const { t } = useTranslation('home');
  const [expanded, setExpanded] = useState(false);
  const compact = useInterfaceDensity() === 'compact';

  if (news.length === 0) return null;

  // In the rail a long feed would push every card below it off screen, so the
  // card stays a card and the tail is one click away.
  const collapsed = bare && !expanded && news.length > RAIL_COLLAPSED_COUNT;
  const shown = collapsed ? news.slice(0, RAIL_COLLAPSED_COUNT) : news;

  return (
    <Flexbox className={bare ? styles.bareList : styles.list}>
      {shown.map((brief) => (
        <NewsItem bare={bare} brief={brief} key={brief.id} showTime={showTime} />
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
          {t('inbox.news.showAll', { count: news.length })}
        </Button>
      )}
    </Flexbox>
  );
});

export default NewsList;
