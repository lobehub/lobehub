'use client';

import { memo } from 'react';

import Avatar from '@/components/Avatar';
import GroupAvatar from '@/features/GroupAvatar';

export interface AgentGroupAvatarProps {
  /**
   * Custom avatar for the group (emoji or url)
   */
  avatar?: string;
  /**
   * Background color for custom avatar
   */
  backgroundColor?: string;
  /**
   * Member avatars to display when no custom avatar
   */
  memberAvatars?: { avatar?: string; background?: string }[];
  /**
   * Avatar size
   */
  size?: number;
}

const AgentGroupAvatar = memo<AgentGroupAvatarProps>(
  ({ avatar, backgroundColor, memberAvatars = [], size = 28 }) => {
    const fallback = (
      <GroupAvatar avatars={memberAvatars} background={backgroundColor} size={size} />
    );

    // If group has custom avatar, show it; fall back to member avatars composition when broken
    if (avatar) {
      return (
        <Avatar
          emojiScaleWithBackground
          avatar={avatar}
          background={backgroundColor}
          brokenFallback={fallback}
          shape="square"
          size={size}
        />
      );
    }

    return fallback;
  },
);

export default AgentGroupAvatar;
