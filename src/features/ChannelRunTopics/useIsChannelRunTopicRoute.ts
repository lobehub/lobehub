import { useParams } from 'react-router';

import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

import { isKnownChannelRunTopic } from './knownChannelRunTopics';
import { useChannelRunTopic } from './useChannelRunTopics';

/**
 * Whether the Agent topic route (`/agent/:aid/:topicId`) opens a Channel run. A Channel run
 * shares the Agent's topic URL but stays out of its own topic list, so:
 * - a run already listed this session, or a loaded topic triggered by a Channel, is one;
 * - a loaded topic of any other trigger is not;
 * - a topic the loaded list does not hold (a link opened cold, an older page) is asked for once
 *   as a Channel run; the read is the one the run's view then shows. Until it answers, the
 *   route renders as a regular topic.
 */
export const useIsChannelRunTopicRoute = (): boolean => {
  const { topicId } = useParams<{ topicId?: string }>();
  const channelsEnabled = useChannelsEnabled();
  const loaded = useChatStore((s): 'channel' | 'none' | 'own' => {
    const topic = topicId ? topicSelectors.getTopicById(topicId)(s) : undefined;
    if (!topic) return 'none';
    return topic.trigger === 'channel' ? 'channel' : 'own';
  });
  const topicsLoaded = useChatStore((s) => !topicSelectors.isUndefinedTopics(s));

  const known = !!topicId && (loaded === 'channel' || isKnownChannelRunTopic(topicId));
  const shouldAsk = channelsEnabled && !!topicId && !known && loaded === 'none' && topicsLoaded;
  const { data } = useChannelRunTopic(shouldAsk ? topicId : undefined);

  return channelsEnabled && (known || (shouldAsk && !!data));
};
