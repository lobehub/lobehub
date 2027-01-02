import type { RecentItem } from '@lobechat/types';
import { agentDisplayName } from '@lobechat/types';
import type { FlexboxProps } from '@lobehub/ui';
import { Flexbox, Icon, Skeleton, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { HashIcon } from 'lucide-react';
import { memo, type ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import AsyncError from '@/components/AsyncError';
import { ICON_SIZE } from '@/const/iconSize';
import { useAgentDisplayMeta } from '@/features/AgentTasks/shared/useAgentDisplayMeta';
// Deep import, not the feature barrel: the inbox renderer loads lazily with
// HomeInbox, and this surface must not pull it into its own chunk.
import { EntityLinkHostProvider } from '@/features/EntityLink/host';
import HomeInbox from '@/features/HomeInbox';
import { filterMyInboxTopics } from '@/features/HomeInbox/scopeTogglePlacement';
import { splitBriefs } from '@/features/HomeInbox/splitBriefs';
import { useHomeInboxTopics } from '@/features/HomeInbox/useHomeInboxTopics';
import Recommendations from '@/features/Recommendations';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useBriefStore } from '@/store/brief';
import { briefListSelectors } from '@/store/brief/selectors';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useHomeStore } from '@/store/home';
import { HOME_TOPIC_RECENTS_PARAMS } from '@/store/home/slices/recent/action';
import { createRecentQueryKey } from '@/store/home/slices/recent/initialState';
import { homeRecentSelectors } from '@/store/home/slices/recent/selectors';
import { useUserStore } from '@/store/user';
import { authSelectors, userProfileSelectors } from '@/store/user/slices/auth/selectors';
import { useDensity, useDensityTokens } from '@/styles/density';
import { markdownToTxt } from '@/utils/markdownToTxt';

import { HOME_ENTITY_PORTAL_SCOPE } from './acceptancePortalView';
import GroupBlock from './components/GroupBlock';
import { homeType } from './components/homeType';
import Time from './components/Time';
import EmptySuggestions from './EmptySuggestions';
import { isRecentsSnapshotSettled, resolveHomeChatContentState } from './homeChatContentState';
import { useHomeSpacing } from './homeDensity';

const COMPACT = ':is(html[data-density="compact"] *)';

const styles = stylex.create({
  description: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  row: {
    borderRadius: cssVar.borderRadiusLG,
    color: 'inherit',
    textDecoration: 'none',
    transition: `background ${cssVar.motionDurationFast}`,
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  /**
   * Box metrics shared by a real row and its skeleton, so the placeholder
   * occupies exactly the space its content will. Kept apart from `row` because
   * the skeleton must not pick up the hover affordance — nothing to click yet.
   */
  rowBox: {
    minWidth: 0,
    marginInline: '-10px',
    paddingBlock: { default: '9px', [COMPACT]: '6px' },
    paddingInline: '10px',
  },
  rowText: {
    flex: '1',
    minWidth: 0,
  },
  topicAvatar: {
    flex: 'none',
    marginBlockStart: '1px',
  },
});

interface HomeModeContentProps {
  /**
   * The rail is folded away, so this column carries the sections it owns: goals
   * and reports stay visible, while suggestions — nothing that happened, only
   * what you could do — land after the recent topics.
   */
  inlineRail?: boolean;
  onSuggestionSelect: (prompt: string) => void;
}

interface RowProps {
  description?: ReactNode;
  href: string;
  icon: ReactNode;
  title: ReactNode;
  /** Sits on the title's own line, after it — an identifier, a badge. */
  titleExtra?: ReactNode;
  trailing?: ReactNode;
}

export { HOME_TOPIC_RECENT_LIMIT } from '@/store/home/slices/recent/action';

const HOME_TOPIC_RECENTS_KEY = createRecentQueryKey(HOME_TOPIC_RECENTS_PARAMS.limit, {
  types: HOME_TOPIC_RECENTS_PARAMS.types,
  view: HOME_TOPIC_RECENTS_PARAMS.view,
});
const EMPTY_RECENTS: RecentItem[] = [];

const FLEX_MIN_WIDTH_0 = { minWidth: 0 };

export const resolveRecentsBadgeCount = (fetched: number, shown: number): number | undefined =>
  Math.min(fetched, shown) || undefined;

/**
 * Reserved width for the trailing timestamp. Relative and absolute forms differ
 * in width ("4 分钟前" vs "8月13日"), and without a shared column each row's
 * avatar drifts to wherever its own time happens to start — the right side of
 * the list reads as ragged instead of as a column.
 */
const TIME_COLUMN_WIDTH = 56;

const Row = memo<RowProps>(({ description, href, icon, title, titleExtra, trailing }) => {
  const { contentGap } = useDensityTokens();

  return (
    <WorkspaceLink to={href} {...stylex.props(styles.rowBox, styles.row)}>
      <Flexbox horizontal align={'flex-start'} gap={contentGap}>
        <Flexbox flex={'none'} paddingBlock={3}>
          {icon}
        </Flexbox>
        <Flexbox className={stylex.props(styles.rowText).className} gap={3}>
          {/* The name takes the space and truncates; anything after it keeps its
              full width, so an identifier stays readable however long the name is. */}
          <Flexbox horizontal align={'center'} gap={8} style={FLEX_MIN_WIDTH_0}>
            <Text ellipsis className={stylex.props(homeType.itemTitle).className}>
              {title}
            </Text>
            {titleExtra}
          </Flexbox>
          {description && (
            <Text className={stylex.props(homeType.supporting, styles.description).className}>
              {description}
            </Text>
          )}
        </Flexbox>
        {trailing}
      </Flexbox>
    </WorkspaceLink>
  );
});

const RecentTopicRow = memo<{ topic: RecentItem }>(({ topic }) => {
  const { largeIconSize } = useDensityTokens();
  const agent = useAgentDisplayMeta(topic.agentId);
  const raw = topic.description?.trim() || topic.lastAssistantMessage?.trim();
  // The snippet is raw markdown (a user note or the last assistant reply);
  // rendered as one plain line, its syntax markers are just noise.
  const description = useMemo(
    () => (raw ? markdownToTxt(raw).replaceAll(/\s+/g, ' ').trim() : undefined),
    [raw],
  );

  return (
    <Row
      description={description}
      href={topic.routePath}
      title={topic.title}
      icon={
        agent ? (
          <AgentAvatar
            agentId={topic.agentId}
            avatar={agent.avatar}
            background={agent.backgroundColor}
            className={stylex.props(styles.topicAvatar).className}
            shape={'circle'}
            size={largeIconSize}
            title={agentDisplayName(agent)}
          />
        ) : (
          <Icon color={cssVar.colorTextDescription} icon={HashIcon} size={ICON_SIZE.md} />
        )
      }
      trailing={
        <Flexbox horizontal align={'center'} flex={'none'} gap={8}>
          <Time date={topic.updatedAt} minWidth={TIME_COLUMN_WIDTH} />
        </Flexbox>
      }
    />
  );
});

interface SkeletonLineProps {
  /** Height of the painted band inside the line box. */
  bar: number;
  flex?: FlexboxProps['flex'];
  /** Line-height of the text role this stands in for, from {@link homeType}. */
  line: number;
  width: number | string;
}

/**
 * A skeleton bar centred in the exact line box of the text it stands in for, so
 * the row already has its final height and nothing reflows when data lands.
 */
const SkeletonLine = memo<SkeletonLineProps>(({ bar, flex, line, width }) => (
  <Flexbox align={'flex-start'} flex={flex} height={line} justify={'center'}>
    <Skeleton height={bar} width={width} />
  </Flexbox>
));

/**
 * Widths per row, shaped like the content they precede: a short name over a
 * longer sentence. Uneven rows read as "a list is coming", not as a filled block.
 */
const SKELETON_ROWS = [
  { description: '86%', title: '38%' },
  { description: '64%', title: '27%' },
  { description: '92%', title: '48%' },
];

/**
 * Loading placeholder for {@link Row}. It mirrors the real row exactly — same
 * padding, same 12px lead gap, same line boxes — and keeps every element a
 * skeleton: a concrete leading icon would read as already-loaded content and
 * then be swapped for an avatar, which is precisely the wrong promise to make.
 */
const SKELETON_LINES = {
  compact: { meta: 16, supporting: 18, title: 20 },
  loose: { meta: 18, supporting: 20, title: 22 },
} as const;

const LoadingRows = memo<{ avatarSize?: number; withTime?: boolean }>(
  ({ avatarSize, withTime }) => {
    const { density, tokens } = useDensity();
    const lines = SKELETON_LINES[density];

    return (
      <Flexbox aria-hidden gap={4}>
        {SKELETON_ROWS.map(({ description, title }, index) => (
          <Flexbox
            horizontal
            align={'flex-start'}
            className={stylex.props(styles.rowBox).className}
            gap={tokens.contentGap}
            key={index}
          >
            <Flexbox flex={'none'} paddingBlock={3}>
              <Skeleton.Avatar
                className={stylex.props(styles.topicAvatar).className}
                shape={'circle'}
                size={avatarSize ?? tokens.largeIconSize}
              />
            </Flexbox>
            <Flexbox className={stylex.props(styles.rowText).className} gap={3}>
              <SkeletonLine bar={14} line={lines.title} width={title} />
              <SkeletonLine bar={12} line={lines.supporting} width={description} />
            </Flexbox>
            {withTime && <SkeletonLine bar={10} flex={'none'} line={lines.meta} width={52} />}
          </Flexbox>
        ))}
      </Flexbox>
    );
  },
);

const HomeModeContent = memo<HomeModeContentProps>(({ inlineRail, onSuggestionSelect }) => {
  const { t } = useTranslation('home');
  const { blockGap } = useHomeSpacing();
  const isLogin = useUserStore(authSelectors.isLogin);
  const authLoaded = useUserStore(authSelectors.isLoaded);
  const myId = useUserStore(userProfileSelectors.userId);
  const recentsCount = useGlobalStore(systemStatusSelectors.homeRecentsCount);
  const hiddenWidgets = useGlobalStore(systemStatusSelectors.hiddenHomeWidgets);
  const recentsHidden = hiddenWidgets.includes('recents');
  // The `recentList` replica paints the last rows on a cold start and
  // revalidates in the background. Workspace topics are shared, so "mine" is
  // narrowed server-side (see `HOME_TOPIC_RECENTS_PARAMS`).
  const useFetchHomeTopicRecents = useHomeStore((s) => s.useFetchHomeTopicRecents);
  const recentsSync = useFetchHomeTopicRecents(!!isLogin && !recentsHidden);
  const storedTopicRecents = useHomeStore(homeRecentSelectors.query(HOME_TOPIC_RECENTS_KEY));
  const topicRecentsConfirmed = useHomeStore(
    homeRecentSelectors.isQueryConfirmed(HOME_TOPIC_RECENTS_KEY),
  );

  const inboxTopics = useHomeInboxTopics(isLogin);
  const mineUnreadCount = useMemo(
    () => filterMyInboxTopics(inboxTopics.unread, myId).length,
    [inboxTopics.unread, myId],
  );
  const mineRunningCount = useMemo(
    () => filterMyInboxTopics(inboxTopics.running, myId).length,
    [inboxTopics.running, myId],
  );
  const useFetchBriefs = useBriefStore((s) => s.useFetchBriefs);
  const briefsSWR = useFetchBriefs(isLogin);
  const briefs = useBriefStore(briefListSelectors.briefs);
  const briefsInit = useBriefStore(briefListSelectors.isBriefsInit);
  const needsYouCount = useMemo(() => splitBriefs(briefs).needsYou.length, [briefs]);
  const topicRecents = storedTopicRecents ?? EMPTY_RECENTS;
  const recentsInit = isRecentsSnapshotSettled(storedTopicRecents, topicRecentsConfirmed);

  // With the recents section switched off nothing is fetched, so it reports as
  // settled-and-empty rather than perpetually loading, and the remaining
  // activity alone decides what this column is.
  const state = resolveHomeChatContentState({
    authLoaded: !!authLoaded,
    hasError: !recentsHidden && !!recentsSync.error,
    isLogin: !!isLogin,
    recentsCount: topicRecents.length,
    recentsInit: recentsHidden || recentsInit,
    activityCount: mineRunningCount + mineUnreadCount + needsYouCount,
    activityError: Boolean(inboxTopics.error || briefsSWR.error),
    activityResolved:
      (inboxTopics.isInit || Boolean(inboxTopics.error)) &&
      (briefsInit || Boolean(briefsSWR.error)),
  });

  // The empty short-circuit predates the fold-in: with the rail open it only
  // skips the main column's own blocks, while news and suggestions live on in
  // the rail. Folded, it would swallow them too — news needs no activity to
  // exist. Mirror the expanded page instead: suggestions first, then whatever
  // folded in (both sections render null when there is nothing to carry).
  if (state === 'empty') {
    // The starters are what the recents section shows when it has nothing to
    // list, so switching that section off takes them with it.
    const starters = recentsHidden ? null : <EmptySuggestions onSelect={onSuggestionSelect} />;

    if (!inlineRail) return starters;

    return (
      <Flexbox gap={blockGap}>
        {starters}
        <EntityLinkHostProvider portal={HOME_ENTITY_PORTAL_SCOPE}>
          <HomeInbox inlineRail variant={'main'} />
        </EntityLinkHostProvider>
        <Recommendations variant={'main'} />
      </Flexbox>
    );
  }

  return (
    <Flexbox gap={blockGap}>
      <EntityLinkHostProvider portal={HOME_ENTITY_PORTAL_SCOPE}>
        <HomeInbox inlineRail={inlineRail} variant={'main'} />
      </EntityLinkHostProvider>
      {!recentsHidden && (state !== 'ready' || topicRecents.length > 0) && (
        <GroupBlock
          count={resolveRecentsBadgeCount(topicRecents.length, recentsCount)}
          title={t('dashboard.chat.recents')}
        >
          {state === 'error' ? (
            <AsyncError
              error={recentsSync.error}
              variant={'inline'}
              onRetry={() => void recentsSync.revalidate()}
            />
          ) : state === 'loading' ? (
            <LoadingRows withTime />
          ) : (
            <Flexbox gap={4}>
              {topicRecents.slice(0, recentsCount).map((item) => (
                <RecentTopicRow key={item.id} topic={item} />
              ))}
            </Flexbox>
          )}
        </GroupBlock>
      )}
      {inlineRail && <Recommendations variant={'main'} />}
    </Flexbox>
  );
});

export default HomeModeContent;
