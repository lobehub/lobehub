import { MessageSquare } from 'lucide-react';
import { lazy } from 'react';

import { routeMeta } from '@/spa/router/routeMeta';

import TopicConversationSkeleton from './Skeleton';

const TopicDynamicMeta = lazy(() => import('./TopicDynamicMeta'));

/** `/topic/:topicId`, titled like an agent chat tab. */
export const topicConversationRouteMeta = routeMeta({
  DynamicMeta: TopicDynamicMeta,
  icon: MessageSquare,
  Skeleton: TopicConversationSkeleton,
  titleKey: 'navigation.chat',
});
