'use client';

import { Center, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useParams } from 'react-router';

import AsyncError from '@/components/AsyncError';
import ConversationSegmentSkeleton from '@/components/Skeleton/Conversation/Segment';

import { getStandaloneTopicAgentHint } from './resolveTopicOwner';
import { useTopicOwner } from './useTopicOwner';

/**
 * Mobile has no Home sidebar to keep, so `/topic/:topicId` opens the topic in its own agent (or
 * group) chat, and a draft `/topic?agent=` opens that agent's new chat.
 */
const MobileTopicRedirect = memo(() => {
  const { t } = useTranslation('topic');
  const { topicId } = useParams<{ topicId?: string }>();
  const { hash, pathname, search } = useLocation();
  const agentHint = getStandaloneTopicAgentHint(pathname, search);
  const { error, missing, owner, revalidate } = useTopicOwner(topicId, agentHint);

  // A desktop Home send's draft (`/topic?agent=`) has no topic yet: open the agent's new chat.
  if (!topicId)
    return (
      <Navigate
        replace
        relative="path"
        to={agentHint ? { hash, pathname: `../agent/${agentHint}` } : '..'}
      />
    );
  if (missing)
    return (
      <Center height="100%">
        <Text type={'secondary'}>{t('standalone.notFound')}</Text>
      </Center>
    );
  if (!owner && error) return <AsyncError error={error} variant="page" onRetry={revalidate} />;
  if (!owner) return <ConversationSegmentSkeleton />;

  const ownerPath = owner.kind === 'group' ? `group/${owner.groupId}` : `agent/${owner.agentId}`;

  // Relative, so a workspace URL (`/:workspaceSlug/topic/:id`) keeps its prefix.
  return (
    <Navigate
      replace
      relative="path"
      to={{ hash, pathname: `../../${ownerPath}/${topicId}`, search }}
    />
  );
});

MobileTopicRedirect.displayName = 'MobileTopicRedirect';

export default MobileTopicRedirect;
