import { MessageSquare } from 'lucide-react';
import { lazy } from 'react';

import AgentConversationLayoutSkeleton from '@/components/Skeleton/Conversation/AgentLayout';
import { routeMeta } from '@/spa/router/routeMeta';

const TopicDynamicMeta = lazy(() => import('./TopicDynamicMeta'));

/** `/topic/:topicId`, titled like an agent chat tab. */
export const topicConversationRouteMeta = routeMeta({
  DynamicMeta: TopicDynamicMeta,
  icon: MessageSquare,
  Skeleton: AgentConversationLayoutSkeleton,
  titleKey: 'navigation.chat',
});
