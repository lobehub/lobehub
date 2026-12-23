'use client';

import { CHANNEL_URL } from '@lobechat/const';
import type { ConversationContext } from '@lobechat/types';
import { formatTokenNumber, formatUsd } from '@lobechat/utils/format';
import { ActionIcon, Center, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { CoinsIcon, Hash } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import AsyncError from '@/components/AsyncError';
import ReadOnlyConversationSkeleton from '@/components/Skeleton/Conversation/ReadOnly';
import { ICON_SIZE } from '@/const/iconSize';
import { ChatList, ConversationProvider } from '@/features/Conversation';
import MessageItem from '@/features/Conversation/Messages';
import NavHeader from '@/features/NavHeader';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import RequesterAvatar from './RequesterAvatar';
import { useChannelRunTopic } from './useChannelRunTopics';

/** Counts and amounts are compared across topics, so digits keep the same width. */
const NUMBER_STYLE = { fontVariantNumeric: 'tabular-nums' } as const;

const renderMessage = (index: number, id: string) => (
  <MessageItem disableEditing id={id} index={index} key={id} />
);

/**
 * A Channel run topic, read-only. It may be another member's run, read by the Agent's owner, so
 * the transcript is held rather than synced and renders with no composer and no message actions:
 * nothing done here writes into the run's context. Follow-ups go through the Channel.
 */
const ChannelRunTopicView = () => {
  const { t } = useTranslation('topic');
  const navigate = useWorkspaceAwareNavigate();
  const { aid, topicId } = useParams<{ aid: string; topicId: string }>();
  const { data, error, isLoading, mutate } = useChannelRunTopic(topicId);
  const context = useMemo<ConversationContext>(
    () => ({
      agentId: aid ?? '',
      topicId: `channel-run:${topicId}`,
      topicShareId: `channel-run:${topicId}`,
    }),
    [aid, topicId],
  );

  if (isLoading && !data) return <ReadOnlyConversationSkeleton />;
  // A failed read is not a missing run: offer a retry rather than calling it gone.
  if (error && !data)
    return <AsyncError error={error} variant={'page'} onRetry={() => void mutate()} />;
  // Not found, or no longer readable: the viewer left the Channel, or the topic was deleted.
  if (!data) {
    return (
      <Center flex={1}>
        <Text type={'secondary'}>{t('channelRunTopics.unavailable')}</Text>
      </Center>
    );
  }

  const { messages, topic } = data;
  const requesterName = topic.requester?.name || t('channelRunTopics.unknownRequester');
  const title = topic.title || topic.preview || t('channelRunTopics.untitled');

  return (
    <Flexbox flex={1} height={'100%'} style={{ minHeight: 0, overflow: 'hidden' }}>
      <NavHeader
        left={
          <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
            <RequesterAvatar name={requesterName} requester={topic.requester} size={20} />
            <Text ellipsis fontSize={14} weight={500}>
              {requesterName}
            </Text>
            <Text ellipsis fontSize={14} type={'secondary'}>
              {title}
            </Text>
          </Flexbox>
        }
        right={
          <Flexbox horizontal align={'center'} gap={12} style={NUMBER_STYLE}>
            {topic.totalTokens > 0 && (
              <Flexbox horizontal align={'center'} gap={3} title={`${topic.totalTokens} tokens`}>
                <Icon icon={CoinsIcon} size={ICON_SIZE.xs} />
                <Text fontSize={12} type={'secondary'}>
                  {formatTokenNumber(topic.totalTokens)}
                </Text>
              </Flexbox>
            )}
            {topic.totalCost > 0 && (
              <Text fontSize={12} type={'secondary'}>
                {formatUsd(topic.totalCost)}
              </Text>
            )}
            <Tag title={t('channelRunTopics.readOnlyHint')}>{t('channelRunTopics.readOnly')}</Tag>
            <ActionIcon
              aria-label={t('channelRunTopics.openChannel')}
              icon={Hash}
              size={'small'}
              title={`${t('channelRunTopics.openChannel')} · ${topic.channel.title}`}
              onClick={() =>
                navigate(CHANNEL_URL(topic.channel.id, topic.thread?.id, topic.channel.projectId))
              }
            />
          </Flexbox>
        }
      />
      <ConversationProvider context={context} messages={messages}>
        <Flexbox flex={1} style={{ minHeight: 0, overflow: 'hidden' }}>
          <ChatList disableActionsBar itemContent={renderMessage} />
        </Flexbox>
      </ConversationProvider>
    </Flexbox>
  );
};

export default ChannelRunTopicView;
