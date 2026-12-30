'use client';

import type { ChatTopic } from '@lobechat/types';
import { memo } from 'react';

import TopicItem from '../List/Item';

interface TopicRowProps {
  showWorkingDirectory?: boolean;
  suppressAgentAvatar?: boolean;
  topic: ChatTopic;
}

/**
 * One sidebar topic row. A Channel run is the same row with its requester and Channel up front, so
 * dragging, the menu, renaming and the running state work on every topic alike.
 */
const TopicRow = memo<TopicRowProps>(({ topic, ...rest }) => (
  <TopicItem
    channelRun={topic.channelRun}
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
));

TopicRow.displayName = 'TopicRow';

export default TopicRow;
