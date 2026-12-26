'use client';

import type { ChannelRunTopicSource, ChatTopic } from '@lobechat/types';
import { Icon, Tooltip } from '@lobehub/ui';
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

import { channelRunTopicUrl } from './channelRunTopicUrl';
import RequesterAvatar from './RequesterAvatar';

/** Where a run was asked: `# channel › thread`. */
export const channelRunTopicPlace = ({
  channel,
  thread,
}: Pick<ChannelRunTopicSource, 'channel' | 'thread'>): string =>
  [`# ${channel.title}`, thread?.title].filter(Boolean).join(' › ');

interface ChannelRunTopicItemProps {
  agentId: string;
  run: ChannelRunTopicSource;
  topic: Pick<ChatTopic, 'id' | 'title'>;
}

/**
 * One Channel run topic as a sidebar row: requester avatar and title. It marks itself the way a
 * bot topic does, with a `#` badge on the avatar (the Channel and Thread in its tooltip).
 */
const ChannelRunTopicItem = memo<ChannelRunTopicItemProps>(({ agentId, run, topic }) => {
  const { t } = useTranslation('topic');
  const active = useChatStore((s) => s.activeTopicId === topic.id);
  const navigate = useWorkspaceAwareNavigate();
  const workspaceSlug = useActiveWorkspaceSlug();

  const path = channelRunTopicUrl(agentId, { ...run, id: topic.id });
  const requesterName = run.requester?.name || t('channelRunTopics.unknownRequester');
  const title =
    channelRunTopicTitle({ preview: run.preview, title: topic.title }) ||
    t('channelRunTopics.untitled');
  const place = channelRunTopicPlace(run);

  return (
    <NavItem
      titleMarquee
      active={active}
      href={buildWorkspaceAwarePath(path, workspaceSlug)}
      title={title}
      titleColor={cssVar.colorText}
      icon={
        <Tooltip title={place}>
          <span aria-label={place} data-testid="channel-run-badge" style={{ lineHeight: 0 }}>
            <AvatarCornerBadge
              corner={<Icon color={cssVar.colorTextDescription} icon={Hash} size={ICON_SIZE.sm} />}
            >
              <RequesterAvatar name={requesterName} requester={run.requester} size={16} />
            </AvatarCornerBadge>
          </span>
        </Tooltip>
      }
      onClick={() => navigate(path)}
    />
  );
});

ChannelRunTopicItem.displayName = 'ChannelRunTopicItem';

export default ChannelRunTopicItem;
