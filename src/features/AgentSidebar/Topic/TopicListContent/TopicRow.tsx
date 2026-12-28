'use client';

import type { ChatTopic } from '@lobechat/types';
import { memo } from 'react';

import ChannelRunTopicItem from '@/features/ChannelRunTopics/ChannelRunTopicItem';
import { useChatStore } from '@/store/chat';

import TopicItem from '../List/Item';

interface TopicRowProps {
  showWorkingDirectory?: boolean;
  suppressAgentAvatar?: boolean;
  topic: ChatTopic;
}

/**
 * One sidebar topic row. A Channel run names its requester and Channel, and opens at the same
 * topic URL as the rest.
 */
const TopicRow = memo<TopicRowProps>(({ topic, ...rest }) => {
  const agentId = useChatStore((s) => s.activeAgentId);

  if (topic.channelRun && agentId)
    return <ChannelRunTopicItem agentId={agentId} run={topic.channelRun} topic={topic} />;

  return (
    <TopicItem
      fav={topic.favorite}
      hasGoal={topic.hasGoal}
      id={topic.id}
      metadata={topic.metadata}
      runStartedAt={topic.runStartedAt}
      status={topic.status}
      title={topic.title}
      trigger={topic.trigger}
      userId={topic.userId}
      {...rest}
    />
  );
});

TopicRow.displayName = 'TopicRow';

export default TopicRow;
