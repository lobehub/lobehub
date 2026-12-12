import type { ChannelRunTopicRequester } from '@lobechat/types';

import AgentAvatar from '@/components/AgentAvatar';
import UserAvatar from '@/components/UserAvatar';

const AVATAR_STYLE = { flex: 'none' } as const;

/** Whoever asked for a Channel run: a person, another Agent, or a member who is gone. */
const RequesterAvatar = ({
  name,
  requester,
  size,
}: {
  name: string;
  requester: ChannelRunTopicRequester | null;
  size: number;
}) =>
  requester?.type === 'agent' ? (
    <AgentAvatar
      agentId={requester.id}
      avatar={requester.avatar}
      name={name}
      shape={'circle'}
      size={size}
      style={AVATAR_STYLE}
    />
  ) : (
    <UserAvatar
      avatar={requester?.avatar}
      name={name}
      shape={'circle'}
      size={size}
      style={AVATAR_STYLE}
    />
  );

export default RequesterAvatar;
