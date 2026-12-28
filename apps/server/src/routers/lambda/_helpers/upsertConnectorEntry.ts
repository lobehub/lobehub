import { builtinToolIdentifierCandidates } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import type { ConnectorModel, DecryptedConnector } from '@/database/models/connector';
import type { ConnectorMetadata } from '@/database/schemas';
import { ConnectorStatus } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { holdsComposioAccount } from '@/database/utils/composioAccounts';
import { hasWorkspaceScopedPermission } from '@/server/services/workspacePermission';

import { isWorkspaceNonOwner } from './assertWorkspaceRowManageable';

/**
 * Create connector entry if not exists (or update metadata), return connectorId.
 *
 * These bootstrap syncs run whenever any member opens a shared skill's detail
 * panel, so an existing row created by someone else must not be rewritten by a
 * non-owner caller — the row is returned read-only (`writable: false`) and the
 * caller skips the tool upsert instead of throwing, keeping browsing intact.
 *
 * The row is the caller's own in any visibility, so a connector switched to
 * private is refreshed in place rather than shadowed by a new shared row that
 * republishes its account to the workspace. The workspace-wide plugin
 * projection can still carry the Composio account of a teammate's private
 * connector: that account is never copied onto a row the caller sees, and no
 * row is created for it (`connectorId: null`). Nor is the projection's account
 * copied onto a private row: only display fields are refreshed there.
 */
export async function upsertConnectorEntry(
  ctx: {
    connectorModel: ConnectorModel;
    serverDB: LobeChatDatabase;
    userId: string;
    workspaceId?: string | null;
    workspaceRole?: string;
  },
  params: {
    avatar?: string;
    composio?: ConnectorMetadata['composio'];
    description?: string;
    identifier: string;
    name: string;
    sourceType: string;
  },
): Promise<{ connectorId: string; writable: boolean } | { connectorId: null; writable: false }> {
  const metadata: ConnectorMetadata = {};
  if (params.description) metadata.description = params.description;
  if (params.avatar) metadata.avatar = params.avatar;

  // Viewers keep browse access: they resolve existing rows read-only below,
  // but must never create or rewrite connector state. These bootstrap
  // endpoints run without the RBAC middleware, so ctx.workspaceRole may be
  // absent — a missing role must NOT be treated as writable; fall back to an
  // explicit member-level permission check (viewers lack agent:update).
  const canWrite = !ctx.workspaceId
    ? true
    : ctx.workspaceRole
      ? ctx.workspaceRole !== 'viewer'
      : await hasWorkspaceScopedPermission({
          action: 'AGENT_UPDATE',
          db: ctx.serverDB,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });

  const accountId = params.composio?.connectedAccountId;
  // A renamed builtin tool keeps its row, and the permissions on it, under the
  // old id; a second row would reset them.
  let row: Awaited<ReturnType<ConnectorModel['findManageableByIdentifier']>> = null;
  for (const identifier of builtinToolIdentifierCandidates(params.identifier)) {
    row = await ctx.connectorModel.findManageableByIdentifier(identifier, undefined, accountId);
    if (row) break;
  }
  const accountIsTeammatePrivate =
    !!accountId &&
    !holdsComposioAccount(row?.metadata?.composio, accountId) &&
    (await ctx.connectorModel.isComposioAccountPrivateToTeammate(accountId));
  // The projection is workspace-wide, so it is no source of truth for a
  // private row's account: copying its block (with the linker it attributes
  // the account to) onto a private row whose metadata merely names the same
  // account id would make the row pass for that member's connection, hiding
  // the legacy connection from everyone else. A private row's account is
  // written by its own OAuth connect path only.
  if (params.composio && !accountIsTeammatePrivate && row?.visibility !== 'private') {
    metadata.composio = params.composio;
  }

  const refresh = async (target: Pick<DecryptedConnector, 'id' | 'metadata' | 'userId'>) => {
    const writable = canWrite && (!isWorkspaceNonOwner(ctx) || target.userId === ctx.userId);
    if (writable) {
      // Preserve runtime-owned metadata (especially Composio account identity)
      // while refreshing display fields from the latest plugin manifest.
      await ctx.connectorModel.update(target.id, {
        metadata: { ...target.metadata, ...metadata },
      });
    }
    return { connectorId: target.id, writable };
  };

  if (row) return refresh(row);

  if (accountIsTeammatePrivate) return { connectorId: null, writable: false };

  if (!canWrite) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Viewers cannot install connectors' });
  }

  // Claimed under the identifier lock every base-row writer takes, so a
  // concurrent install of the same identifier never adds a second base row.
  const claim = await ctx.connectorModel.createUnlessIdentifierHeld({
    identifier: params.identifier,
    isEnabled: true,
    metadata,
    name: params.name,
    sourceType: params.sourceType as any,
    status: ConnectorStatus.connected,
  });
  if ('holder' in claim) return refresh(claim.holder);
  return { connectorId: claim.created.id, writable: true };
}
