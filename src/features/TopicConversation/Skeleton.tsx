'use client';

import AgentConversationLayoutSkeleton from '@/components/Skeleton/Conversation/AgentLayout';
import { WorkingOverviewDefaultOpenContext } from '@/features/Conversation/WorkingSidebar/overviewDefault';

/** The agent chat skeleton, with the overview card closed like the page itself. */
const TopicConversationSkeleton = () => (
  <WorkingOverviewDefaultOpenContext value={false}>
    <AgentConversationLayoutSkeleton />
  </WorkingOverviewDefaultOpenContext>
);

export default TopicConversationSkeleton;
