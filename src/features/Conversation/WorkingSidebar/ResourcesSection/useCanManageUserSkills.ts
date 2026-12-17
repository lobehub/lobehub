import { useResourceAccess } from '@/features/ResourcePermission/useResourceAccess';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';

export const useCanManageUserSkills = (agentId: string) => {
  const { allowed } = usePermission('edit_own_content');
  const visibility = useAgentStore((s) => s.agentMap[agentId]?.visibility);
  const { canEditResource, isAccessResolved } = useResourceAccess(
    'agent',
    visibility === 'private' ? undefined : agentId || undefined,
  );
  return Boolean(agentId && allowed && isAccessResolved && canEditResource);
};

/**
 * Promoting the agent's own registry skills into the library. The server admits
 * only the agent's creator or a workspace owner, so this keys off the
 * fail-closed `canManageResource` (creator / admin), not edit access: a member
 * with edit access to a shared agent may write and delete its skills
 * (`useCanManageUserSkills`), but not move them into the library.
 */
export const useCanManageAgentOwnedSkills = (agentId: string) => {
  const { allowed } = usePermission('edit_own_content');
  const visibility = useAgentStore((s) => s.agentMap[agentId]?.visibility);
  const { canManageResource } = useResourceAccess(
    'agent',
    visibility === 'private' ? undefined : agentId || undefined,
  );
  return Boolean(agentId && allowed && canManageResource);
};
