'use client';

import { memo } from 'react';

import { buildAgentProfileTabPath } from '@/features/AgentProfileTabs/tabOptions';
import { useResourceAccess } from '@/features/ResourcePermission/useResourceAccess';
import { usePermission } from '@/hooks/usePermission';
import AgentAvatarLink from '@/routes/(main)/agent/features/Conversation/Header/AgentAvatarLink';
import { useAgentStore } from '@/store/agent';

/**
 * The way from the chat to the character card, and from its page menu to every other setting of
 * the agent. Without edit access that page sends the member back, so they get no link.
 */
const CharacterCardLink = memo(() => {
  const agentId = useAgentStore((s) => s.activeAgentId);
  const { allowed } = usePermission('edit_own_content');
  const { canEditResource, isAccessResolved } = useResourceAccess('agent', agentId);

  if (!agentId || !allowed || !isAccessResolved || !canEditResource) return null;

  return <AgentAvatarLink agentId={agentId} to={buildAgentProfileTabPath(agentId, 'character')} />;
});

CharacterCardLink.displayName = 'CharacterCardLink';

export default CharacterCardLink;
