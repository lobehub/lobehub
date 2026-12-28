import {
  AgentProviderAccountLoginModel,
  AgentProviderAccountModel,
} from '@/database/models/agentQuota';
import type { LobeChatDatabase } from '@/database/type';

/** Whether a device reported a Codex login of its own. `deviceRowId` is `devices.id`. */
export const isCodexSignedInOnDevice = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  deviceRowId: string,
): Promise<boolean> => {
  const [logins, accounts] = await Promise.all([
    new AgentProviderAccountLoginModel(db, scope.userId, scope.workspaceId).listByDevice(
      deviceRowId,
    ),
    new AgentProviderAccountModel(db, scope.userId, scope.workspaceId).list(),
  ]);
  const codexIds = new Set(accounts.filter((a) => a.provider === 'codex').map((a) => a.id));
  return logins.some((login) => codexIds.has(login.accountId));
};
