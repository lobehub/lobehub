import { TRPCError } from '@trpc/server';

import type { DecryptedConnector } from '@/database/models/connector';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import type { LobeChatDatabase } from '@/database/type';
import { assertConnectorMaintainable } from '@/server/routers/lambda/_helpers/connectorManagePolicy';

/**
 * Whether `userId` may still store an OAuth authorization on `connector` when
 * the flow finishes. Membership and the workspace's connector policy can change
 * while the provider's consent page is open, so the policy `startOAuth`
 * applied is applied again with the user's current role. Personal flows pass.
 */
export const canFinishConnectorOAuth = async (
  serverDB: LobeChatDatabase,
  {
    connector,
    userId,
    workspaceId,
  }: { connector: DecryptedConnector; userId: string; workspaceId?: string | null },
): Promise<boolean> => {
  if (!workspaceId) return true;

  const member = await new WorkspaceMemberModel(serverDB, userId).getMember(workspaceId, userId);
  if (!member?.role) return false;

  try {
    await assertConnectorMaintainable(
      { serverDB, userId, workspaceId, workspaceRole: member.role },
      connector,
    );
    return true;
  } catch (error) {
    if (error instanceof TRPCError) return false;
    throw error;
  }
};
