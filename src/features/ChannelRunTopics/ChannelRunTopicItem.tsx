'use client';

import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import type { ChannelRunTopic } from '@lobechat/types';
import { Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { Hash } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { ICON_SIZE } from '@/const/iconSize';
import { channelRunTopicTitle } from '@/features/AgentTopicManager/utils';
import NavItem from '@/features/NavPanel/components/NavItem';
import { AvatarCornerBadge } from '@/features/TopicCreatorAvatar';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useChatStore } from '@/store/chat';

import RequesterAvatar from './RequesterAvatar';

/** Where a run was asked: `# channel › thread`, or the Thread alone under its Channel's group. */
export const channelRunTopicPlace = (
  topic: Pick<ChannelRunTopic, 'channel' | 'thread'>,
  showChannel: boolean,
): string | undefined => {
  const parts = [
    showChannel ? `# ${topic.channel.title}` : undefined,
    topic.thread?.title || undefined,
  ].filter(Boolean);
  if (parts.length === 0) return undefined;
  return showChannel ? parts.join(' › ') : `› ${parts[0]}`;
};

interface ChannelRunTopicItemProps {
  agentId: string;
  /**
   * Name the Channel on the row: set where the run sits among the Agent's own topics, unset
   * under its Channel's group header.
   */
  showChannel?: boolean;
  topic: ChannelRunTopic;
}

/**
 * One Channel run topic as a sidebar row: requester avatar, title, and where it was asked.
 * Among the Agent's own topics the row marks itself the way a bot topic does, with a `#`
 * badge on the avatar (the Channel and Thread in its tooltip), and keeps a single line.
 */
const ChannelRunTopicItem = memo<ChannelRunTopicItemProps>(({ agentId, showChannel, topic }) => {
  const { t } = useTranslation('topic');
  const active = useChatStore((s) => s.activeTopicId === topic.id);
  const navigate = useWorkspaceAwareNavigate();
  const workspaceSlug = useActiveWorkspaceSlug();

  // Opens at the Agent's topic URL, beside the same sidebar as its own topics.
  const path = AGENT_CHAT_TOPIC_URL(agentId, topic.id);
  const requesterName = topic.requester?.name || t('channelRunTopics.unknownRequester');
  const title = channelRunTopicTitle(topic) || t('channelRunTopics.untitled');
  const place = channelRunTopicPlace(topic, !!showChannel);
  const avatar = <RequesterAvatar name={requesterName} requester={topic.requester} size={16} />;

  return (
    <NavItem
      titleMarquee
      active={active}
      href={buildWorkspaceAwarePath(path, workspaceSlug)}
      title={title}
      titleColor={cssVar.colorText}
      description={
        place && !showChannel ? (
          <Flexbox style={{ overflow: 'hidden' }}>
            <Text ellipsis fontSize={12} style={{ color: cssVar.colorTextDescription }}>
              {place}
            </Text>
          </Flexbox>
        ) : undefined
      }
      icon={
        showChannel ? (
          <Tooltip title={place}>
            <span aria-label={place} data-testid="channel-run-badge" style={{ lineHeight: 0 }}>
              <AvatarCornerBadge
                corner={
                  <Icon color={cssVar.colorTextDescription} icon={Hash} size={ICON_SIZE.sm} />
                }
              >
                {avatar}
              </AvatarCornerBadge>
            </span>
          </Tooltip>
        ) : (
          avatar
        )
      }
      onClick={() => navigate(path)}
    />
  );
});

ChannelRunTopicItem.displayName = 'ChannelRunTopicItem';

export default ChannelRunTopicItem;
