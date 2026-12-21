'use client';

import { TOPIC_URL } from '@lobechat/const';
import { Center, Flexbox, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useParams } from 'react-router';

import AsyncError from '@/components/AsyncError';
import { RenderProfiler } from '@/components/RenderProfiler';
import ConversationSegmentSkeleton from '@/components/Skeleton/Conversation/Segment';
import { useRegisterArtboardTool } from '@/features/Artboard';
import { useAgentConversationCoordinate } from '@/features/Conversation/useAgentConversationCoordinate';
import { WorkingOverviewDefaultOpenContext } from '@/features/Conversation/WorkingSidebar/overviewDefault';
import ConversationWorkspace from '@/features/Conversation/Workspace';
import { useInitAgentConfig } from '@/hooks/useInitAgentConfig';
import { useAgentIdStoreSync } from '@/routes/(main)/agent/_layout/useAgentIdStoreSync';
import ChatConversation from '@/routes/(main)/agent/features/Conversation';
import ChatHydration from '@/routes/(main)/agent/features/Conversation/ChatHydration';
import ChatHeader from '@/routes/(main)/agent/features/Conversation/Header';

import { useTopicOwner } from './useTopicOwner';

const getTopicPath = (_agentId: string, topicId: string) => TOPIC_URL(topicId);

/** The conversation once its agent is known: the agent chat, framed by the Home sidebar. */
const AgentTopicConversation = memo<{ agentId: string; topicId: string }>(
  ({ agentId, topicId }) => {
    const agent = useInitAgentConfig(agentId);
    // The pane's own conversation coordinate: the global store on web, the tab's
    // route on Electron, where split panes of different agents share one store.
    const [paneAgentId] = useAgentConversationCoordinate();
    useAgentIdStoreSync({ activeId: agentId, topicFromPath: topicId });
    useRegisterArtboardTool();

    if (agent.error)
      return <AsyncError error={agent.error} variant="page" onRetry={agent.mutate} />;

    const ready = !agent.isLoading && paneAgentId === agentId;

    return (
      <RenderProfiler region={'conversation'}>
        {/* Home already frames this conversation; the overview card waits to be asked for. */}
        <WorkingOverviewDefaultOpenContext value={false}>
          <ConversationWorkspace floatingHeader header={<ChatHeader showAgentAvatar />}>
            {ready ? (
              <>
                <ChatHydration getTopicPath={getTopicPath} />
                <Flexbox
                  height={'100%'}
                  style={{ minHeight: 0, overflow: 'hidden', position: 'relative' }}
                  width={'100%'}
                >
                  <ChatConversation />
                </Flexbox>
              </>
            ) : (
              <ConversationSegmentSkeleton />
            )}
          </ConversationWorkspace>
        </WorkingOverviewDefaultOpenContext>
      </RenderProfiler>
    );
  },
);

AgentTopicConversation.displayName = 'AgentTopicConversation';

/**
 * `/topic/:topicId`: one conversation opened from Home (e.g. Recent) without leaving it, so the
 * Home sidebar stays and only the right side changes. A group topic opens in its group chat.
 */
const TopicConversation = memo(() => {
  const { t } = useTranslation('topic');
  const { topicId } = useParams<{ topicId: string }>();
  const { hash, search } = useLocation();
  const { error, missing, owner, revalidate } = useTopicOwner(topicId);

  if (!topicId) return null;
  if (missing)
    return (
      <Center height="100%">
        <Text type={'secondary'}>{t('standalone.notFound')}</Text>
      </Center>
    );
  if (!owner && error) return <AsyncError error={error} variant="page" onRetry={revalidate} />;
  if (!owner) return <ConversationSegmentSkeleton />;

  if (owner.kind === 'group')
    return (
      // Relative, so a workspace URL (`/:workspaceSlug/topic/:id`) keeps its prefix.
      <Navigate
        replace
        relative="path"
        to={{ hash, pathname: `../../group/${owner.groupId}/${topicId}`, search }}
      />
    );

  return <AgentTopicConversation agentId={owner.agentId} topicId={topicId} />;
});

TopicConversation.displayName = 'TopicConversation';

export default TopicConversation;
