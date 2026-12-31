'use client';

import type { ChannelRunTopicSource } from '@lobechat/types';
import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { Hash } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { AvatarCornerBadge } from '@/features/TopicCreatorAvatar';

import RequesterAvatar from './RequesterAvatar';

/** Where a run was asked: `# channel › thread`. */
export const channelRunTopicPlace = ({
  channel,
  thread,
}: Pick<ChannelRunTopicSource, 'channel' | 'thread'>): string =>
  [`# ${channel.title}`, thread?.title].filter(Boolean).join(' › ');

interface ChannelRunAvatarProps {
  /** The run's execution status, which takes the badge from the `#` while there is one. */
  corner?: ReactNode;
  run: ChannelRunTopicSource;
}

/**
 * Leads a Channel run's topic row: who asked, marked the way a bot topic is, with a `#` badge
 * (the Channel and Thread in its tooltip).
 */
const ChannelRunAvatar = memo<ChannelRunAvatarProps>(({ corner, run }) => {
  const { t } = useTranslation('topic');
  const place = channelRunTopicPlace(run);

  return (
    <Tooltip title={place}>
      <span aria-label={place} data-testid="channel-run-badge" style={{ lineHeight: 0 }}>
        <AvatarCornerBadge
          corner={
            corner ?? <Icon color={cssVar.colorTextDescription} icon={Hash} size={ICON_SIZE.sm} />
          }
        >
          <RequesterAvatar
            name={run.requester?.name || t('channelRunTopics.unknownRequester')}
            requester={run.requester}
            size={20}
          />
        </AvatarCornerBadge>
      </span>
    </Tooltip>
  );
});

ChannelRunAvatar.displayName = 'ChannelRunAvatar';

export default ChannelRunAvatar;
