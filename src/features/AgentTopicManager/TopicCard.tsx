'use client';

import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import { formatPrice, formatTokenNumber } from '@lobechat/utils/format';
import { Block, Checkbox, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleDollarSign, FolderIcon, GitBranchIcon, MessageSquare, Pin, Zap } from 'lucide-react';
import { memo, type MouseEvent, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { getPlatformIcon } from '@/features/AgentChannel/const';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActivityTime } from '@/hooks/useActivityTime';
import { useDensityTokens } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';
import type { ChatTopic } from '@/types/topic';

import StatusDot from './StatusDot';
import { useTopicsViewStore } from './store';
import { topicPreviewText } from './topicPreview';
import { getProjectInfo } from './utils';

const CARD_HOVER_SHADOW = '0 4px 12px rgb(0 0 0 / 6%)';

const styles = stylex.create({
  card: {
    cursor: 'pointer',
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    /* min-height keeps short cards consistent without forcing tall empty
       whitespace — preview + footer can still grow the card naturally. */
    minHeight: {
      'default': '140px',
      ':is(html[data-density="compact"] *)': '120px',
    },
    padding: densityTokens['--lobe-density-space-lg'],
    transition: 'transform 0.18s, box-shadow 0.18s, border-color 0.18s',
    transform: {
      'default': null,
      ':hover': 'translateY(-1px)',
    },
    boxShadow: {
      'default': null,
      ':hover': CARD_HOVER_SHADOW,
    },
  },
  // The card's hover shadow still wins over the selection ring on hover.
  cardSelected: {
    borderColor: cssVar.colorPrimary,
    boxShadow: {
      'default': `0 0 0 1px ${cssVar.colorPrimary}`,
      ':hover': CARD_HOVER_SHADOW,
    },
  },
  checkbox: {
    position: 'absolute',
    zIndex: 1,
    insetBlockStart: densityTokens['--lobe-density-space-md'],
    insetInlineEnd: densityTokens['--lobe-density-space-md'],
  },
  checkboxBox: {
    borderColor: cssVar.colorBorder,
  },
  description: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: '2',
  },
  footer: {
    /* push to bottom so cards with short content keep the stats row anchored */
    marginBlockStart: 'auto',
    paddingBlockStart: densityTokens['--lobe-density-space-md'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorSplit,
  },
  projectLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  /* Long folder / branch names must truncate inside the card instead of
     overflowing its border. */
  projectTag: {
    alignSelf: 'flex-start',
    minWidth: 0,
    maxWidth: '100%',
  },
  // The tag's icon, its first child.
  projectTagIcon: {
    flexShrink: 0,
  },
  title: {
    overflow: 'hidden',
    display: '-webkit-box',
    flex: '1',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: '1',
  },
  /* Reserve space for the absolutely positioned checkbox (18px + gap)
     so long titles don't run underneath it. */
  titleRow: {
    paddingInlineEnd: '28px',
    fontSize: '14px',
  },
});

interface TopicCardProps {
  agentId: string;
  topic: ChatTopic;
}

const TopicCard = memo<TopicCardProps>(({ topic, agentId }) => {
  const { t } = useTranslation('topic');
  const navigate = useWorkspaceAwareNavigate();
  const tokens = useDensityTokens();

  const selectMode = useTopicsViewStore((s) => s.selectMode);
  const selected = useTopicsViewStore((s) => s.selectedIds.includes(topic.id));
  const toggleSelected = useTopicsViewStore((s) => s.toggleSelected);
  const toggleSelectMode = useTopicsViewStore((s) => s.toggleSelectMode);

  const handleClick = useCallback(
    (e: MouseEvent) => {
      if (selectMode || e.metaKey || e.ctrlKey) {
        e.preventDefault();
        toggleSelected(topic.id);
        return;
      }
      navigate(AGENT_CHAT_TOPIC_URL(agentId, topic.id));
    },
    [selectMode, topic.id, agentId, toggleSelected, navigate],
  );

  const handleCheckboxChange = useCallback(() => {
    if (!selectMode) toggleSelectMode();
    toggleSelected(topic.id);
  }, [selectMode, topic.id, toggleSelected, toggleSelectMode]);

  const stopPropagation = useCallback((e: MouseEvent) => {
    e.stopPropagation();
  }, []);

  const project = getProjectInfo(topic);
  const status = topic.status ?? 'active';
  // Bot source platform icon (same identity mark as the sidebar topic item).
  const botPlatform = topic.metadata?.bot?.platform;
  const BotPlatformIcon = botPlatform ? getPlatformIcon(botPlatform) : undefined;
  // Preview priority: user-written description → AI history summary → first user
  // message (sliced server-side when neither richer field exists).
  const firstMessage = topic.firstUserMessage?.trim();
  const preview =
    topic.description?.trim() ||
    topic.historySummary?.trim() ||
    (firstMessage && topicPreviewText(firstMessage));
  const updatedAt = useActivityTime(topic.updatedAt);
  // Postgres `numeric` / `int` round-trip through TRPC/JSON as strings in
  // some shapes, so coerce defensively before any `.toFixed` / format call.
  const messageCount = Number(topic.messageCount ?? 0);
  const tokenUsage = Number(topic.tokenUsage ?? 0);
  const cost = Number(topic.cost ?? 0);

  return (
    <Block
      className={stylex.props(styles.card, selected && styles.cardSelected).className}
      gap={tokens.spaceSm}
      variant={'outlined'}
      onClick={handleClick}
    >
      <div {...stylex.props(styles.checkbox)} onClick={stopPropagation}>
        <Checkbox
          checked={selected}
          classNames={{ checkbox: stylex.props(styles.checkboxBox).className }}
          size={18}
          onChange={handleCheckboxChange}
        />
      </div>

      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.titleRow).className}
        gap={6}
      >
        {topic.favorite && (
          <Icon icon={Pin} style={{ color: cssVar.colorTextTertiary, flexShrink: 0 }} />
        )}
        {BotPlatformIcon && (
          <BotPlatformIcon
            color={cssVar.colorTextDescription}
            size="1em"
            style={{ flexShrink: 0 }}
          />
        )}
        <Text
          className={stylex.props(styles.title).className}
          fontSize={tokens.fontSize}
          lineHeight={`${tokens.lineHeight}px`}
          weight={600}
        >
          {topic.title || t('defaultTitle')}
        </Text>
      </Flexbox>

      {preview && (
        <Text
          className={stylex.props(styles.description).className}
          fontSize={12}
          type={'secondary'}
        >
          {preview}
        </Text>
      )}

      {project && (
        <Flexbox gap={4}>
          <Tag
            className={stylex.props(styles.projectTag).className}
            size={'small'}
            title={project.path}
            icon={
              <Icon className={stylex.props(styles.projectTagIcon).className} icon={FolderIcon} />
            }
          >
            <span {...stylex.props(styles.projectLabel)}>{project.path}</span>
          </Tag>
          {project.branch && (
            <Tag
              className={stylex.props(styles.projectTag).className}
              size={'small'}
              title={project.branch}
              icon={
                <Icon
                  className={stylex.props(styles.projectTagIcon).className}
                  icon={GitBranchIcon}
                />
              }
            >
              <span {...stylex.props(styles.projectLabel)}>{project.branch}</span>
            </Tag>
          )}
        </Flexbox>
      )}

      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.footer).className}
        justify={'space-between'}
      >
        <Flexbox
          horizontal
          align={'center'}
          gap={10}
          style={{ color: cssVar.colorTextQuaternary, fontSize: 11 }}
        >
          {messageCount > 0 && (
            <Flexbox horizontal align={'center'} gap={3}>
              <Icon icon={MessageSquare} />
              {messageCount}
            </Flexbox>
          )}
          {tokenUsage > 0 && (
            <Flexbox horizontal align={'center'} gap={3} title={`${tokenUsage} tokens`}>
              <Icon icon={Zap} />
              {formatTokenNumber(tokenUsage)}
            </Flexbox>
          )}
          {cost > 0 && (
            <Flexbox horizontal align={'center'} gap={3} title={`$${cost.toFixed(4)}`}>
              <Icon icon={CircleDollarSign} />
              {formatPrice(cost, 2)}
            </Flexbox>
          )}
          <span title={updatedAt.title}>{updatedAt.text}</span>
        </Flexbox>
        <StatusDot status={status} />
      </Flexbox>
    </Block>
  );
});

TopicCard.displayName = 'AgentTopicCard';

export default TopicCard;
