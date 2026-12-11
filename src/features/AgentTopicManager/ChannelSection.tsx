'use client';

import { AGENT_CHANNEL_RUN_TOPIC_URL } from '@lobechat/const';
import type { ChannelRunTopic } from '@lobechat/types';
import { formatPrice, formatTokenNumber } from '@lobechat/utils/format';
import { Block, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { media } from '@lobehub/ui/stylex/media.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleDollarSign, Hash, Zap } from 'lucide-react';
import { Fragment, type KeyboardEvent, memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import RequesterAvatar from '@/features/ChannelRunTopics/RequesterAvatar';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActivityTime } from '@/hooks/useActivityTime';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { useDensity, useDensityTokens } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import { channelRunTopicTitle, getTimeGroupTitle } from './utils';

export const channelCardStyles = stylex.create({
  // Same column rules as the topic grid, so these cards line up with the topics below them.
  grid: {
    display: 'grid',
    gap: densityTokens['--lobe-density-content-gap'],
    gridTemplateColumns: {
      default: 'repeat(auto-fill, minmax(min(280px, 100%), 1fr))',
      [media.md]: 'repeat(auto-fill, minmax(min(240px, 100%), 1fr))',
    },
    minWidth: 0,
    width: '100%',
  },
  card: {
    cursor: 'pointer',
    minHeight: 96,
    padding: densityTokens['--lobe-density-space-lg'],
    transform: { 'default': null, ':hover': 'translateY(-1px)' },
    boxShadow: { 'default': null, ':hover': '0 4px 12px rgb(0 0 0 / 6%)' },
    transitionDuration: '0.18s',
    transitionProperty: 'transform, box-shadow',
  },
  cardCompact: {
    minHeight: 84,
  },
  icon: { color: cssVar.colorTextDescription, flexShrink: 0 },
  title: {
    flex: '1',
    minWidth: 0,
  },
  preview: {
    display: '-webkit-box',
    overflow: 'hidden',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
  },
  footer: {
    color: cssVar.colorTextQuaternary,
    fontSize: 11,
    marginBlockStart: 'auto',
  },
  // Matches the topic grid's time group titles.
  groupTitle: {
    color: cssVar.colorTextSecondary,
    fontSize: 13,
    fontWeight: 500,
    marginBlockStart: densityTokens['--lobe-density-space-sm'],
    paddingBlockEnd: 4,
  },
  where: {
    minWidth: 0,
  },
});

/** Counts and amounts are compared across cards, so digits keep the same width. */
const NUMBER_STYLE = { fontVariantNumeric: 'tabular-nums' } as const;

const ChannelRunTopicCard = memo<{ agentId: string; topic: ChannelRunTopic }>(
  ({ agentId, topic }) => {
    const { t } = useTranslation('topic');
    const navigate = useWorkspaceAwareNavigate();
    const { compact, tokens } = useDensity();
    const activity = useActivityTime(topic.updatedAt ?? topic.createdAt);
    const open = () => navigate(AGENT_CHANNEL_RUN_TOPIC_URL(agentId, topic.id));
    const requesterName = topic.requester?.name || t('channelRunTopics.unknownRequester');
    const title = channelRunTopicTitle(topic) || t('channelRunTopics.untitled');
    // The request is the title when the run has none; show it below only when it adds something.
    const preview = topic.title?.trim() ? topic.preview?.trim() : undefined;
    const where = topic.thread?.title
      ? `${topic.channel.title} › ${topic.thread.title}`
      : topic.channel.title;
    const { totalCost, totalTokens } = topic;

    return (
      <Block
        gap={tokens.spaceSm}
        role={'link'}
        tabIndex={0}
        variant={'outlined'}
        className={
          stylex.props(channelCardStyles.card, compact && channelCardStyles.cardCompact).className
        }
        onClick={open}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === 'Enter') open();
        }}
      >
        <Flexbox horizontal align={'center'} gap={8}>
          <RequesterAvatar name={requesterName} requester={topic.requester} size={20} />
          <Text
            ellipsis
            className={stylex.props(channelCardStyles.title).className}
            fontSize={tokens.fontSize}
            lineHeight={`${tokens.lineHeight}px`}
            title={`${requesterName} · ${title}`}
            weight={600}
          >
            {title}
          </Text>
        </Flexbox>
        {preview && (
          <Text
            className={stylex.props(channelCardStyles.preview).className}
            fontSize={12}
            type={'secondary'}
          >
            {preview}
          </Text>
        )}
        <Flexbox horizontal align={'center'} gap={4} title={where}>
          <Icon
            className={stylex.props(channelCardStyles.icon).className}
            icon={Hash}
            size={ICON_SIZE.xs}
          />
          <Text
            ellipsis
            className={stylex.props(channelCardStyles.where).className}
            fontSize={12}
            type={'secondary'}
          >
            {where}
          </Text>
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={12} {...stylex.props(channelCardStyles.footer)}>
          <span>{requesterName}</span>
          <span title={activity.title}>{activity.text}</span>
          {totalTokens > 0 && (
            <Flexbox
              horizontal
              align={'center'}
              gap={3}
              style={NUMBER_STYLE}
              title={`${totalTokens} tokens`}
            >
              <Icon icon={Zap} />
              {formatTokenNumber(totalTokens)}
            </Flexbox>
          )}
          {totalCost > 0 && (
            <Flexbox
              horizontal
              align={'center'}
              gap={3}
              style={NUMBER_STYLE}
              title={`$${totalCost.toFixed(4)}`}
            >
              <Icon icon={CircleDollarSign} />
              {formatPrice(totalCost, 2)}
            </Flexbox>
          )}
        </Flexbox>
      </Block>
    );
  },
);

ChannelRunTopicCard.displayName = 'AgentTopicManagerChannelRunTopicCard';

interface ChannelSectionProps {
  agentId: string;
  groups: Array<{ children: ChannelRunTopic[]; id: string }>;
  showGroupTitles: boolean;
}

/**
 * The private topics the Agent ran Channel requests in, by time like the Agent's own topics. Each
 * opens read-only: the viewer's own runs, and, for the Agent's owner, every workspace member's run.
 * The description names only what this viewer sees, so it switches on whether they own the Agent.
 */
const ChannelSection = memo<ChannelSectionProps>(({ agentId, groups, showGroupTitles }) => {
  const { t } = useTranslation('topic');
  const { contentGap } = useDensityTokens();
  const ownerId = useAgentStore((s) => agentByIdSelectors.getAgentById(agentId)(s)?.userId);
  const viewerId = useUserStore(userProfileSelectors.userId);
  const isOwner = !!viewerId && ownerId === viewerId;
  if (groups.every((group) => group.children.length === 0)) return null;

  return (
    <Flexbox gap={contentGap}>
      <Flexbox gap={2}>
        <Text fontSize={13} type={'secondary'} weight={500}>
          {t('management.channels.title')}
        </Text>
        <Text fontSize={12} type={'secondary'}>
          {t(
            isOwner
              ? 'management.channels.runTopicsDesc.owner'
              : 'management.channels.runTopicsDesc.requester',
          )}
        </Text>
      </Flexbox>
      {groups.map((group) =>
        group.children.length === 0 ? null : (
          <Fragment key={group.id}>
            {showGroupTitles && (
              <Text as={'div'} className={stylex.props(channelCardStyles.groupTitle).className}>
                {getTimeGroupTitle(group.id, t)}
              </Text>
            )}
            <div {...stylex.props(channelCardStyles.grid)}>
              {group.children.map((topic) => (
                <ChannelRunTopicCard agentId={agentId} key={topic.id} topic={topic} />
              ))}
            </div>
          </Fragment>
        ),
      )}
    </Flexbox>
  );
});

ChannelSection.displayName = 'AgentTopicManagerChannelSection';

export default ChannelSection;
