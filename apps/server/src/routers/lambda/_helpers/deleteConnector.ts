import { upsertPluginMode } from '@lobechat/types';

import { AgentModel } from '@/database/models/agent';
import type { ConnectorModel, DecryptedConnector } from '@/database/models/connector';
import type { PluginModel } from '@/database/models/plugin';
import type { LobeChatDatabase } from '@/database/type';
import { deleteRemoteComposioAccounts } from '@/server/services/composio/accounts';
import { removeByConnector } from '@/server/services/inboundWebhook/lifecycle';

import { listExclusiveComposioAccountIds } from './composioAccountBinding';
import { removeComposioProjection } from './composioProjection';

/**
 * Remove a connector the caller may maintain, with everything that hangs on
 * it: its Composio accounts, their legacy projection, its subscriptions and
 * the pin on the agent that owns it.
 */
export const deleteConnectorEntirely = async (
  ctx: {
    connectorModel: ConnectorModel;
    pluginModel: PluginModel;
    serverDB: LobeChatDatabase;
    userId: string;
    workspaceId?: string | null;
  },
  target: DecryptedConnector,
): Promise<void> => {
  // The accounts this row names may also be held by other rows: a teammate's
  // private connector, or one the caller may not maintain. Then the remote
  // account and its projection are not this row's to remove; the row itself
  // still goes.
  const accountIds = await listExclusiveComposioAccountIds(ctx, target);
  await deleteRemoteComposioAccounts(accountIds);

  // Personal Composio connections still carry the legacy plugin projection.
  // Agent-scoped connections never create one, so do not remove a base
  // plugin that may belong to a separate personal connection.
  const connectedAccountId = target.metadata?.composio?.connectedAccountId;
  if (!target.agentId && connectedAccountId && accountIds.includes(connectedAccountId)) {
    await removeComposioProjection(ctx.pluginModel, { ...target, connectedAccountId });
  }

  const workspaceId = ctx.workspaceId ?? undefined;
  await removeByConnector(ctx.serverDB, { userId: ctx.userId, workspaceId }, target.id);
  await ctx.connectorModel.delete(target.id);

  // Agent-owned connector: also unpin its tool from the owning agent's
  // `plugins`, so deleting it here matches the agent-profile delete (row +
  // pin) and never leaves a dangling pin. Done server-side because the
  // unified settings page has no safe access to an arbitrary agent's config
  // (mirrors the profile page's client-side unpin, `upsertPluginMode(...,
  // 'auto')`). Idempotent: re-running on an already-unpinned agent is a no-op.
  if (target.agentId) {
    const agentModel = new AgentModel(ctx.serverDB, ctx.userId, workspaceId);
    const config = await agentModel.getAgentConfigById(target.agentId);
    if (config) {
      await agentModel.update(target.agentId, {
        plugins: upsertPluginMode(config.plugins ?? undefined, target.identifier, 'auto') as any,
      });
    }
  }
};
