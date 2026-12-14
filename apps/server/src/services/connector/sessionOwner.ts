import type { DecryptedConnector } from '@/database/models/connector';
import type { McpSessionOwner } from '@/server/services/mcp';

/**
 * Who a connector's MCP session belongs to: the calling user, in the
 * connector's workspace. Sessions are never shared across users, even when
 * their connection params match (a public server needs no per-user auth).
 */
export const connectorSessionOwner = (
  connector: Pick<DecryptedConnector, 'userId' | 'workspaceId'>,
  ctx: { userId?: string | null },
): McpSessionOwner => ({
  userId: ctx.userId ?? connector.userId,
  workspaceId: connector.workspaceId,
});
