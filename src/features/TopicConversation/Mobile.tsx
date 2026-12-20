'use client';

import { Center, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useParams } from 'react-router';

import AsyncError from '@/components/AsyncError';
import ConversationSegmentSkeleton from '@/components/Skeleton/Conversation/Segment';

import { useTopicOwner } from './useTopicOwner';

/**
 * Mobile has no Home sidebar to keep, so `/topic/:topicId` opens the topic in its own agent (or
 * group) chat.
 */
const MobileTopicRedirect = memo(() => {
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
