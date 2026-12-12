import { useEffect } from 'react';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useResourceAccess } from '@/features/ResourcePermission/useResourceAccess';
import { rememberAgentManagementAccess } from '@/helpers/agentManagementAccess';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

/**
 * Resolve whether the current caller manages an Agent rather than merely
 * editing or using it through Workspace Member Permissions.
 *
 * Authors and Workspace admins (`canManage`) configure the shared Agent row;
 * ordinary members use the Agent's member-selection policy even when General
 * access grants them edit capability.
 */
export const useAgentManagementAccess = (
  agentId?: string,
  /** The agent's row when the caller already holds it (e.g. a project's members) and the store may not. */
  agentRow?: { visibility?: string | null; workspaceId?: string | null },
) => {
  const storedAgent = useAgentStore((s) =>
    agentId ? agentByIdSelectors.getAgentById(agentId)(s) : undefined,
  );
  const agent = storedAgent ?? agentRow;
  const isAgentLoading = !!agentId && !agent;
  const isPublicWorkspaceAgent = !!agent?.workspaceId && agent.visibility !== 'private';
  // Channels can surface Agents from another Workspace. The server scopes the
  // access lookup to the active Workspace and answers NOT_FOUND for those, so
  // skip the request and treat them as not manageable from here.
  const activeWorkspaceId = useActiveWorkspaceId();
  const isOtherWorkspaceAgent =
    isPublicWorkspaceAgent && !!activeWorkspaceId && agent.workspaceId !== activeWorkspaceId;
  const shouldCheckAccess = isPublicWorkspaceAgent && !isOtherWorkspaceAgent;
  const { allowed: canEditContent } = usePermission('edit_own_content');
  const { canManageResource, isAccessConfirmed, isAccessResolved } = useResourceAccess(
    'agent',
    shouldCheckAccess ? agentId : undefined,
  );

  const canManageAgent =
    !isAgentLoading &&
    !isOtherWorkspaceAgent &&
    (!isPublicWorkspaceAgent || (isAccessResolved && canEditContent && canManageResource));
  // A persisted record may predate a downgrade: the manager-vs-member answer
  // published below waits for this session's server answer.
  const isAccessLoading =
    isAgentLoading || (shouldCheckAccess && (!isAccessResolved || !isAccessConfirmed));

  // Publish every resolved answer for the runtime resolvers (store actions
  // can't run this hook) so send/regenerate route with the same
  // manager-vs-member decision the picker rendered.
  const currentUserId = useUserStore(userProfileSelectors.userId);
  useEffect(() => {
    if (!agentId || !currentUserId || isAccessLoading) return;
    rememberAgentManagementAccess(currentUserId, agentId, canManageAgent);
  }, [agentId, currentUserId, canManageAgent, isAccessLoading]);

  return { canManageAgent, isAccessLoading };
};
