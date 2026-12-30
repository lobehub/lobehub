import type { MetaData } from '@lobechat/types';
import isEqual from 'fast-deep-equal';
import type { ReactNode } from 'react';

import AgentGroupAvatar from '@/features/AgentGroupAvatar';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupSelectors } from '@/store/agentGroup/selectors';

import { contextSelectors, useConversationStore } from '../../store';

interface GroupLeaderFace {
  /** What the row shows instead of the agent's own meta. */
  avatar: MetaData;
  customAvatarRender?: () => ReactNode;
  isLeader: boolean;
}

/**
 * Who a leader's message is from. An agent of the user's own that leads the group
 * speaks as itself; the built-in leader has no face (its title is literally
 * "Supervisor"), so it speaks as the group.
 */
export const useGroupLeader = (
  agentId: string | null | undefined,
  avatar: MetaData,
  metadata?: { isSupervisor?: boolean; orchestrationRole?: string } | null,
): GroupLeaderFace => {
  const groupId = useConversationStore(contextSelectors.groupId) ?? '';
  // A regenerated answer comes without the flag, so the leader also counts by its id.
  const leaderId = useAgentGroupStore(
    (s) => agentGroupSelectors.getGroupById(groupId)(s)?.supervisorAgentId,
  );
  const isLeader =
    metadata?.orchestrationRole === 'supervisor' ||
    !!metadata?.isSupervisor ||
    (!!agentId && agentId === leaderId);
  const isOwnAgent = useAgentGroupStore((s) => {
    const member = agentGroupSelectors.getAgentByIdFromGroup(groupId, agentId ?? '')(s);
    return !!member && !member.virtual;
  });
  const groupMeta = useAgentGroupStore((s) => agentGroupSelectors.getGroupMeta(groupId)(s));
  const memberAvatars = useAgentGroupStore(
    (s) => agentGroupSelectors.getGroupMemberAvatars(groupId)(s),
    isEqual,
  );

  if (!isLeader || isOwnAgent) return { avatar, isLeader };

  return {
    // Drop `name` too, or the renderer's name-first resolution would surface the
    // agent's personal name over the group title.
    avatar: { ...avatar, name: undefined, title: groupMeta.title },
    customAvatarRender: () => (
      <AgentGroupAvatar
        avatar={groupMeta.avatar}
        backgroundColor={groupMeta.backgroundColor}
        memberAvatars={memberAvatars}
      />
    ),
    isLeader,
  };
};
