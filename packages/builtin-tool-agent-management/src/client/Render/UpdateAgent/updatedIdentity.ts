import { agentDisplayName } from '@lobechat/types';

import type { AgentIdentity } from '../../Inspector/agentIdentity';

/**
 * Who the agent is after an update, or nothing when the update left that alone.
 * What the call changed wins over the store, so an agent given only a new face
 * keeps its name and one given only a new name keeps its face. The role shows
 * beside the name only when the call changed it.
 */
export const resolveUpdatedIdentity = (
  meta: AgentIdentity | null | undefined,
  stored: AgentIdentity | null | undefined,
): { avatar?: string | null; label?: string; role?: string } | undefined => {
  if (!meta?.name && !meta?.title && !meta?.avatar) return;

  const label = agentDisplayName({
    name: meta.name ?? stored?.name,
    title: meta.title ?? stored?.title,
  });

  return {
    avatar: meta.avatar || stored?.avatar,
    label,
    role: meta.title && meta.title !== label ? meta.title : undefined,
  };
};
