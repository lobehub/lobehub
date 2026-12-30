import type { ConnectorLinkProfile } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { ConnectorModel, type DecryptedConnector } from '@/database/models/connector';
import {
  type ConnectorLinkAuthorizationResult,
  ConnectorLinkNotFoundError,
  type ConnectorLinkTarget,
} from '@/database/models/connectorLink';
import { ConnectorToolModel } from '@/database/models/connectorTool';
import type { LobeChatDatabase } from '@/database/type';
import { getComposioClient } from '@/libs/composio';
import { listComposioToolkitActions } from '@/libs/composio/toolkitTools';
import { inferCrudType } from '@/libs/mcp/utils';
import { canFinishConnectorOAuth } from '@/server/services/connector/oauthCallbackAccess';
import { getAppConnectorOAuthIdentity } from '@/server/services/connector/oauthIdentity';
import {
  generateConnectorOAuthState,
  readConnectorOAuthCompletion,
  saveConnectorOAuthCompletion,
} from '@/server/services/connector/stateStore';
import { redisService } from '@/server/services/redis';
import type { ComposioAccountFlow } from '@/server/services/redis/connectorOAuth';

import { resolveComposioAuthConfigId } from './authConfig';

const COMPOSIO_START_PATH = '/api/composio/oauth/start';

/**
 * Remove accounts at Composio, best-effort: one already gone, or Composio
 * being unavailable, must not keep the local connection from being removed.
 */
export const deleteRemoteComposioAccounts = async (
  connectedAccountIds: string[],
): Promise<void> => {
  for (const id of new Set(connectedAccountIds)) {
    try {
      await getComposioClient().connectedAccounts.delete(id);
    } catch (error) {
      console.warn('[Composio] Failed to delete remote connection:', error);
    }
  }
};

/**
 * Start connecting a further account to a Composio connector, or signing one
 * of its accounts in again. Nothing is written to the connector until the
 * sign-in finished ({@link finishComposioAccountFlow}): the connected accounts
 * keep working meanwhile, and an abandoned sign-in leaves no trace on it.
 *
 * It ends at the page MCP connectors end at, so every client that can connect
 * an account of those, the desktop app's own window included, can do this too.
 */
export const startComposioAccountFlow = async (params: {
  connector: DecryptedConnector;
  linkTarget: ConnectorLinkTarget;
  userId: string;
  workspaceId?: string;
}): Promise<{ authorizationUrl: string; callbackUrl: string; flowId: string }> => {
  const { connector, linkTarget, userId, workspaceId } = params;
  const appSlug = connector.metadata?.composio?.appSlug;
  if (!appSlug)
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Connector is not a Composio connection' });

  const composioClient = getComposioClient();
  const authConfigId = await resolveComposioAuthConfigId(composioClient, {
    appSlug,
    identifier: connector.identifier,
  });
  const flowId = generateConnectorOAuthState();
  const { callbackUrl } = getAppConnectorOAuthIdentity();
  const finishUrl = new URL(callbackUrl);
  finishUrl.searchParams.set('state', flowId);

  const request = await composioClient.connectedAccounts.link(userId, authConfigId, {
    allowMultiple: true,
    callbackUrl: finishUrl.toString(),
  });
  if (!request.redirectUrl)
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Composio returned no authorization page',
    });

  await redisService.connectorOAuth.saveComposioFlow(flowId, {
    authConfigId,
    connectedAccountId: request.id,
    connectorId: connector.id,
    linkTarget,
    lobeUserId: userId,
    redirectUrl: request.redirectUrl,
    workspaceId,
  });

  // The desktop window recognises the end of a flow by the `state` it started
  // with, which Composio's page does not carry: start at our own address.
  const startUrl = new URL(COMPOSIO_START_PATH, callbackUrl);
  startUrl.searchParams.set('state', flowId);
  return { authorizationUrl: startUrl.toString(), callbackUrl, flowId };
};

/** What Composio calls the account it connected, when it knows (`Connected as …`). */
const readProfile = (account: { state?: unknown }): ConnectorLinkProfile | undefined => {
  const displayName = (account.state as { val?: { displayName?: unknown } } | undefined)?.val
    ?.displayName;
  if (typeof displayName !== 'string' || !displayName.trim()) return;
  return { name: displayName.trim() };
};

/**
 * An app connected before Composio could list its tools has none, and offers
 * nothing to a run. Its tools are the app's, not the account's, so one that has
 * them keeps them.
 */
const syncMissingTools = async (
  db: LobeChatDatabase,
  connector: DecryptedConnector,
  { lobeUserId, workspaceId }: ComposioAccountFlow,
) => {
  const toolModel = new ConnectorToolModel(db, lobeUserId, workspaceId);
  const existing = await toolModel.queryByConnector(connector.id, { includeUnavailable: true });
  const appSlug = connector.metadata?.composio?.appSlug;
  if (existing.length > 0 || !appSlug) return;

  const actions = await listComposioToolkitActions(getComposioClient(), appSlug);
  await toolModel.upsertMany(
    connector.id,
    actions.map(({ description, inputSchema, name }) => ({
      crudType: inferCrudType(name),
      description,
      inputSchema,
      toolName: name,
    })),
  );
  await new ConnectorModel(db, lobeUserId, workspaceId).getComposioAccountModel().projectTools(
    connector.id,
    actions.map(({ description, inputSchema, name }) => ({
      description,
      name,
      parameters: inputSchema,
    })),
  );
};

export type ComposioAccountFlowResult =
  | ({ connectorId: string; status: 'finished' } & ConnectorLinkAuthorizationResult)
  | { reason: string; status: 'failed' }
  | { status: 'pending' };

/**
 * End a flow without storing its account. An account signed in for a connector
 * that is gone, no longer the user's to change, or by somebody else belongs to
 * nothing: do not leave it authorized at Composio.
 */
export const abandonComposioAccountFlow = async (
  db: LobeChatDatabase,
  flowId: string,
  { connectedAccountId, lobeUserId, workspaceId }: ComposioAccountFlow,
): Promise<void> => {
  await redisService.connectorOAuth.deleteComposioFlow(flowId);
  const connectorModel = new ConnectorModel(db, lobeUserId, workspaceId);
  if ((await connectorModel.queryComposioAccountHolders(connectedAccountId)).length === 0)
    await deleteRemoteComposioAccounts([connectedAccountId]);
};

/**
 * Store the account of a flow once Composio reports it connected. A reloaded
 * callback page may call this for one flow at the same time or again: the
 * account is stored once.
 *
 * Only the callback page calls it, having verified that the browser Composio
 * sent back is signed in as `flow.lobeUserId`. Composio reporting the account
 * connected is not enough: its sign-in page can be passed on to somebody else,
 * whose account must not end up on the connector.
 */
export const finishComposioAccountFlow = async (
  db: LobeChatDatabase,
  flowId: string,
  flow: ComposioAccountFlow,
): Promise<ComposioAccountFlowResult> => {
  const account = await getComposioClient().connectedAccounts.get(flow.connectedAccountId);
  if (['EXPIRED', 'FAILED', 'INACTIVE', 'REVOKED'].includes(account.status)) {
    await redisService.connectorOAuth.deleteComposioFlow(flowId);
    await deleteRemoteComposioAccounts([flow.connectedAccountId]);
    return { reason: 'authorization_failed', status: 'failed' };
  }
  if (account.status !== 'ACTIVE') return { status: 'pending' };

  const connectorModel = new ConnectorModel(db, flow.lobeUserId, flow.workspaceId);
  const connector = await connectorModel.findById(flow.connectorId);
  const abandon = async (reason: string): Promise<ComposioAccountFlowResult> => {
    await abandonComposioAccountFlow(db, flowId, flow);
    return { reason, status: 'failed' };
  };
  if (!connector?.metadata?.composio) return abandon('connector_not_found');
  if (
    !(await canFinishConnectorOAuth(db, {
      connector,
      userId: flow.lobeUserId,
      workspaceId: flow.workspaceId,
    }))
  )
    return abandon('workspace_forbidden');
  if (
    flow.linkTarget.kind === 'existing' &&
    !(await connectorModel.getComposioAccountModel().has(connector.id, flow.linkTarget.linkId))
  )
    return abandon('account_not_found');

  // One caller stores the account. A second one running late could otherwise
  // bring back an account the user has removed in between.
  if (!(await redisService.connectorOAuth.deleteComposioFlow(flowId))) {
    const completion = await readConnectorOAuthCompletion(flowId);
    if (!completion) return { status: 'pending' };
    const { connectorId, linkId, outcome } = completion;
    return { connectorId, linkId, outcome, status: 'finished' };
  }

  const applied = await connectorModel
    .getComposioAccountModel()
    .applyAuthorization(connector.id, {
      authConfigId: flow.authConfigId,
      authorizerId: flow.lobeUserId,
      connectedAccountId: flow.connectedAccountId,
      profile: readProfile(account),
      target: flow.linkTarget,
    })
    .catch(async (error) => {
      if (error instanceof ConnectorLinkNotFoundError) return undefined;
      // Not stored: reloading the callback page tries again
      await redisService.connectorOAuth.saveComposioFlow(flowId, flow).catch(() => {});
      throw error;
    });
  // The connector or the account was removed since the checks above
  if (!applied) return abandon('account_not_found');
  const { replacedAccountId, ...result } = applied;
  if (
    replacedAccountId &&
    (await connectorModel.queryComposioAccountHolders(replacedAccountId)).length === 0
  )
    await deleteRemoteComposioAccounts([replacedAccountId]);

  await syncMissingTools(db, connector, flow).catch((error) =>
    console.warn('[Composio] Failed to list the tools of a connected app:', error),
  );

  // The account is stored: a window that misses the callback only loses its
  // toast if this fails.
  await saveConnectorOAuthCompletion(flowId, {
    connectorId: connector.id,
    lobeUserId: flow.lobeUserId,
    workspaceId: flow.workspaceId,
    ...result,
  }).catch((error) => console.warn('[Composio] Failed to record the finished flow:', error));

  return { connectorId: connector.id, status: 'finished', ...result };
};
