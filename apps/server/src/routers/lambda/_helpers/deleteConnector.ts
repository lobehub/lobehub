import { upsertPluginMode } from '@lobechat/types';

import { AgentModel } from '@/database/models/agent';
import type { ConnectorModel, DecryptedConnector } from '@/database/models/connector';
import { ConnectorLinkNotFoundError } from '@/database/models/connectorLink';
import type { PluginModel } from '@/database/models/plugin';
import type { LobeChatDatabase } from '@/database/type';
import { listComposioAccountIds, listComposioAccounts } from '@/database/utils/composioAccounts';
import { deleteRemoteComposioAccounts } from '@/server/services/composio/accounts';
import { removeByConnector } from '@/server/services/inboundWebhook/lifecycle';

import {
  findComposioAccountConflict,
  listExclusiveComposioAccountIds,
} from './composioAccountBinding';
import { removeComposioProjection } from './composioProjection';

type ConnectorToDelete = Pick<
  DecryptedConnector,
  'agentId' | 'id' | 'identifier' | 'metadata' | 'visibility'
>;

interface DeleteConnectorCtx {
  connectorModel: ConnectorModel;
  pluginModel: PluginModel;
  serverDB: LobeChatDatabase;
  userId: string;
  workspaceId?: string | null;
  workspaceRole?: string;
}

/**
 * Delete a Composio connector's row, and return the accounts to remove at
 * Composio with it. An account connected meanwhile is one of them: a sign-in
 * finishing after this finds no connector, and cleans up after itself.
 *
 * An account may also be held by other rows: a teammate's private connector, or
 * one the caller may not maintain. Then the remote account and its projection
 * are not this row's to remove; the row itself still goes.
 *
 * With `onlyAccountId` it goes only while that is the one account it holds;
 * undefined when another was connected meanwhile, and nothing was removed.
 */
export const deleteComposioConnectorRow = async (
  ctx: Pick<DeleteConnectorCtx, 'connectorModel' | 'userId' | 'workspaceId' | 'workspaceRole'> &
    Parameters<typeof listExclusiveComposioAccountIds>[0],
  target: Pick<ConnectorToDelete, 'id' | 'metadata'>,
  onlyAccountId?: string,
): Promise<string[] | undefined> => {
  let accountIds = onlyAccountId
    ? [onlyAccountId]
    : listComposioAccountIds(target.metadata?.composio);
  for (;;) {
    const exclusive = await listExclusiveComposioAccountIds(ctx, target, accountIds);
    const current = await ctx.connectorModel
      .getComposioAccountModel()
      .deleteWithAccounts(target.id, accountIds, {
        sharedAccountIds: accountIds.filter((id) => !exclusive.includes(id)),
      });
    if (current.deleted) return exclusive;
    if (onlyAccountId) return;
    accountIds = current.accountIds;
  }
};

/**
 * Remove a connector the caller may maintain, with everything that hangs on
 * it: its Composio accounts, their legacy projection, its subscriptions and
 * the pin on the agent that owns it.
 *
 * With `onlyAccountId` it goes only while that is the one Composio account it
 * holds; false when another was connected meanwhile, and nothing was removed.
 */
export const deleteConnectorEntirely = async (
  ctx: DeleteConnectorCtx,
  target: ConnectorToDelete,
  onlyAccountId?: string,
): Promise<boolean> => {
  const accountIds = target.metadata?.composio
    ? await deleteComposioConnectorRow(ctx, target, onlyAccountId)
    : [];
  if (!accountIds) return false;
  await deleteRemoteComposioAccounts(accountIds);

  // Personal Composio connections still carry the legacy plugin projection.
  // Agent-scoped connections never create one, so do not remove a base
  // plugin that may belong to a separate personal connection.
  // It names one of the row's accounts, not always the first.
  if (!target.agentId) {
    for (const connectedAccountId of accountIds)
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
  return true;
};

/**
 * Remove one account of a Composio connector the caller may maintain, from the
 * connector and at Composio. The connector goes with its last one: an app
 * without an account is not connected. One already gone is left at that.
 */
export const removeComposioAccount = async (
  ctx: DeleteConnectorCtx,
  target: ConnectorToDelete,
  connectedAccountId: string,
): Promise<void> => {
  const conflict = await findComposioAccountConflict(ctx, target, connectedAccountId);
  for (;;) {
    const removed = await ctx.connectorModel
      .getComposioAccountModel()
      .remove(target.id, connectedAccountId)
      .catch((error) => {
        if (error instanceof ConnectorLinkNotFoundError) return 'missing' as const;
        throw error;
      });
    if (removed === 'missing') return;
    if (removed === 'removed') {
      // Another row the caller may not act on still runs it
      if (!conflict) await deleteRemoteComposioAccounts([connectedAccountId]);
      return;
    }
    // Another account connected in between keeps the connector: remove just this one
    if (await deleteConnectorEntirely(ctx, target, connectedAccountId)) return;
  }
};

/**
 * {@link removeComposioAccount} for the account the user sees as `linkId`.
 * Signing it in again meanwhile gives it another Composio account and keeps its
 * link: remove whichever it has until the link is gone.
 */
export const removeComposioLink = async (
  ctx: DeleteConnectorCtx,
  connectorId: string,
  linkId: string,
): Promise<void> => {
  for (;;) {
    const connector = await ctx.connectorModel.findById(connectorId);
    const account =
      connector && listComposioAccounts(connector).find((item) => item.linkId === linkId);
    if (!connector || !account) return;
    await removeComposioAccount(ctx, connector, account.connectedAccountId);
  }
};
