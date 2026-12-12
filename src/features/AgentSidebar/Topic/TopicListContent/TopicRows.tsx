'use client';

import type { ChatTopic } from '@lobechat/types';
import { memo } from 'react';

import ChannelRunTopicItem from '@/features/ChannelRunTopics/ChannelRunTopicItem';
import { type SidebarTopicRow } from '@/features/ChannelRunTopics/mergeIntoTopicList';
import { useChatStore } from '@/store/chat';

import TopicItem from '../List/Item';

const OwnTopicItem = ({ topic }: { topic: ChatTopic }) => (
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
  />
);

interface TopicRowsProps {
  /** The rows with the Agent's Channel runs among its topics; when unset, `topics` alone. */
  rows?: SidebarTopicRow[];
  topics?: ChatTopic[];
}

/**
 * Sidebar topic rows. A Channel run names its Channel on the row, since it sits among the
 * Agent's own topics; opening one switches the sidebar to the Channel run list, so it is never
 * the active row here.
 */
const TopicRows = memo<TopicRowsProps>(({ rows, topics }) => {
  const agentId = useChatStore((s) => s.activeAgentId);

  if (!rows) return topics?.map((topic) => <OwnTopicItem key={topic.id} topic={topic} />);

  return rows.map((row) =>
    row.kind === 'topic' ? (
      <OwnTopicItem key={row.topic.id} topic={row.topic} />
    ) : agentId ? (
      <ChannelRunTopicItem showChannel agentId={agentId} key={row.topic.id} topic={row.topic} />
    ) : null,
  );
});

TopicRows.displayName = 'TopicRows';

export default TopicRows;
