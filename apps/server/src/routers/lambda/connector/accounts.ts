import type { ConnectorOIDCConfig } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import type { ConnectorModel } from '@/database/models/connector';
import {
  type ConnectorLinkModel,
  ConnectorLinkNameTakenError,
  ConnectorLinkNotFoundError,
} from '@/database/models/connectorLink';
import {
  listComposioAccounts,
  listSelectableComposioAccounts,
} from '@/database/utils/composioAccounts';
import {
  deleteRemoteComposioAccounts,
  finishComposioAccountFlow,
  startComposioAccountFlow,
} from '@/server/services/composio/accounts';
import { loadConnectorLinksMap } from '@/server/services/connector/links';
import {
  buildAuthorizationUrl,
  discoverConnectorOAuth,
  resolveConnectorClient,
  resolveConnectorOAuthScopes,
  toClientInformation,
} from '@/server/services/connector/oauth';
import { resolveConnectorOAuthIdentity } from '@/server/services/connector/oauthIdentity';
import {
  generateConnectorOAuthState,
  readConnectorOAuthCompletion,
  saveConnectorOAuthState,
} from '@/server/services/connector/stateStore';
import { redisService } from '@/server/services/redis';
import { sanitizeReturnTo } from '@/server/services/scm/scope';

import { findComposioAccountConflict } from '../_helpers/composioAccountBinding';
import { assertConnectorMaintainable } from '../_helpers/connectorManagePolicy';
import { deleteConnectorEntirely } from '../_helpers/deleteConnector';
import { connectorProcedure, connectorWriteProcedure } from './procedures';

/** The connector holding account `linkId`; NOT_FOUND when either is out of reach. */
const findAccountConnector = async (
  ctx: { connectorLinkModel: ConnectorLinkModel; connectorModel: ConnectorModel },
  id: string,
  linkId: string,
) => {
  const connector = await ctx.connectorModel.findById(id);
  const exists = connector?.metadata?.composio
    ? listComposioAccounts(connector).some((account) => account.linkId === linkId)
    : connector && (await ctx.connectorLinkModel.findById(id, linkId));
  if (!connector || !exists)
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Connector account not found' });
  return connector;
};

export const connectorAccountProcedures = {
  startOAuth: connectorWriteProcedure
    .input(
      z.object({
        /**
         * The caller expects the result from the returned `callbackUrl`. One
         * that only knows the `redirect_uri` of the authorization URL would
         * never see it when that address passes the browser on.
         */
        acceptsCallbackUrl: z.boolean().optional(),
        id: z.string().uuid(),
        returnTo: z.string().optional(),
        link: z
          .discriminatedUnion('mode', [
            z.object({ mode: z.literal('add') }),
            z.object({ mode: z.literal('reauthorize'), linkId: z.string() }),
          ])
          .optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const connector = await ctx.connectorModel.findById(input.id);
      if (!connector) throw new TRPCError({ code: 'NOT_FOUND', message: 'Connector not found' });
      // Re-authorizing replaces the stored OAuth credentials with the caller's.
      await assertConnectorMaintainable(ctx, connector);
      if (connector.metadata?.composio) {
        const accounts = listSelectableComposioAccounts(connector);
        const linkId =
          input.link?.mode === 'reauthorize'
            ? input.link.linkId
            : input.link
              ? undefined
              : accounts[0]?.linkId;
        if (linkId && !accounts.some((account) => account.linkId === linkId))
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Connector account not found' });
        return startComposioAccountFlow({
          connector,
          linkTarget: linkId ? { kind: 'existing', linkId } : { kind: 'new' },
          userId: ctx.userId,
          workspaceId: ctx.workspaceId ?? undefined,
        });
      }
      if (!connector.mcpServerUrl) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Connector has no MCP server URL' });
      }

      if (
        input.link?.mode === 'add' &&
        (connector.sourceType !== 'custom' || connector.mcpConnectionType !== 'http')
      )
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Multiple accounts require a custom HTTP connector',
        });
      const links = (await loadConnectorLinksMap([connector], ctx)).get(connector.id) ?? [];
      const linkTarget =
        input.link?.mode === 'add'
          ? { kind: 'new' as const }
          : input.link?.mode === 'reauthorize'
            ? { kind: 'existing' as const, linkId: input.link.linkId }
            : links.length
              ? { kind: 'existing' as const, linkId: links[0].id }
              : { kind: 'new' as const };
      if (linkTarget.kind === 'existing' && !links.some((link) => link.id === linkTarget.linkId))
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Connector account not found' });
      const existing: ConnectorOIDCConfig = connector.oidcConfig ?? { scheme: 'dcr' };
      const identity = resolveConnectorOAuthIdentity({
        acceptsCallbackUrl: input.acceptsCallbackUrl,
        existing,
      });
      const { callbackUrl, redirectUri } = identity;
      if (callbackUrl !== redirectUri && !input.acceptsCallbackUrl)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message:
            'This version of LobeHub cannot authorize this connector. Update the app or reload the page, then try again.',
        });

      // 1. Discover the authorization server backing the MCP resource.
      // Discovery and registration failures below are server-compatibility
      // problems the user must fix in their OAuth setup, not internal errors —
      // surface them as BAD_REQUEST with the reason so the form can show it.
      const discovery = await discoverConnectorOAuth(connector.mcpServerUrl).catch(
        (error: unknown) => {
          throw new TRPCError({
            cause: error,
            code: 'BAD_REQUEST',
            message: (error as Error)?.message ?? String(error),
          });
        },
      );

      const { authorizationServerUrl, metadata } = discovery;
      const scopes = resolveConnectorOAuthScopes({
        discovery,
        existingScopes: existing.scopes,
        preRegistered: existing.scheme === 'pre_registration',
      });

      // 2. Resolve the OAuth client: pre-registration, CIMD, then DCR.
      const { clientId, clientSecret, scheme, tokenEndpointAuthMethod } =
        await resolveConnectorClient({
          authorizationServerUrl,
          existing,
          identity,
          metadata,
          scopes,
        }).catch((error: unknown) => {
          throw new TRPCError({
            cause: error,
            code: 'BAD_REQUEST',
            message: (error as Error)?.message ?? String(error),
          });
        });

      // 3. Persist the resolved config so the callback + refresh can reuse it.
      const resolvedOidc: ConnectorOIDCConfig = {
        ...existing,
        authorizationEndpoint: metadata.authorization_endpoint,
        clientId,
        clientSecret,
        issuer: authorizationServerUrl,
        redirectUri,
        registrationEndpoint: metadata.registration_endpoint,
        scheme,
        scopes,
        tokenEndpoint: metadata.token_endpoint,
        tokenEndpointAuthMethod,
      };
      await ctx.connectorModel.update(input.id, { oidcConfig: resolvedOidc });

      // 4. Build the authorize URL (with PKCE) and stash the verifier under `state`.
      // A new account needs a chance to pick which one. When a further account is
      // added, a forced login is the fallback: the browser session would otherwise
      // authorize the account that is already connected.
      const advertisedPrompts = (metadata as { prompt_values_supported?: unknown })
        .prompt_values_supported;
      const promptCandidates =
        linkTarget.kind === 'new' && Array.isArray(advertisedPrompts)
          ? (links.length ? ['select_account', 'login'] : ['select_account']).filter((prompt) =>
              advertisedPrompts.includes(prompt),
            )
          : [];
      const state = generateConnectorOAuthState();
      const { authorizationUrl, codeVerifier } = await buildAuthorizationUrl({
        authorizationServerUrl,
        clientInformation: toClientInformation(resolvedOidc),
        promptCandidates,
        metadata,
        redirectUri,
        resource: connector.mcpServerUrl,
        scopes,
        state,
      });

      await saveConnectorOAuthState(state, {
        authorizationServerUrl,
        codeVerifier,
        connectorId: input.id,
        lobeUserId: ctx.userId,
        linkTarget,
        // Only an in-app path may ever be followed after the callback.
        returnTo: sanitizeReturnTo(input.returnTo),
        workspaceId: ctx.workspaceId ?? undefined,
      });

      return { authorizationUrl, callbackUrl, flowId: state };
    }),

  oauthResult: connectorProcedure
    .input(z.object({ flowId: z.string() }))
    .query(async ({ input, ctx }) => {
      const isOwnFlow = (flow: { lobeUserId: string; workspaceId?: string }) =>
        flow.lobeUserId === ctx.userId && (flow.workspaceId ?? null) === (ctx.workspaceId ?? null);
      const result = await readConnectorOAuthCompletion(input.flowId);
      if (!result) {
        // A Composio sign-in whose window never came back to the callback page:
        // Composio knows whether it finished.
        const flow = await redisService.connectorOAuth.readComposioFlow(input.flowId);
        if (flow && isOwnFlow(flow)) {
          const finished = await finishComposioAccountFlow(ctx.serverDB, input.flowId, flow);
          if (finished.status === 'finished')
            return { linkId: finished.linkId, outcome: finished.outcome };
        }
      }
      if (!result || !isOwnFlow(result))
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Authorization result not found' });
      return { linkId: result.linkId, outcome: result.outcome };
    }),

  renameLink: connectorWriteProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        linkId: z.string(),
        name: z.string().trim().min(1).max(64),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const connector = await findAccountConnector(ctx, input.id, input.linkId);
      await assertConnectorMaintainable(ctx, connector);
      try {
        const model = connector.metadata?.composio
          ? ctx.connectorModel.getComposioAccountModel()
          : ctx.connectorLinkModel;
        await model.rename(input.id, input.linkId, input.name);
      } catch (error) {
        if (error instanceof ConnectorLinkNameTakenError)
          throw new TRPCError({ code: 'CONFLICT', message: error.message });
        if (error instanceof ConnectorLinkNotFoundError)
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Connector account not found' });
        throw error;
      }
    }),

  deleteLink: connectorWriteProcedure
    .input(z.object({ id: z.string().uuid(), linkId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const connector = await findAccountConnector(ctx, input.id, input.linkId);
      await assertConnectorMaintainable(ctx, connector);
      if (!connector.metadata?.composio) {
        await ctx.connectorLinkModel.remove(input.id, input.linkId);
        return;
      }

      const account = listComposioAccounts(connector).find((item) => item.linkId === input.linkId);
      if (!account) return;
      const conflict = await findComposioAccountConflict(
        ctx,
        connector,
        account.connectedAccountId,
      );
      const removed = await ctx.connectorModel
        .getComposioAccountModel()
        .remove(connector.id, account.connectedAccountId);
      // An app without an account is not connected: the connection goes whole
      if (removed === 'last') await deleteConnectorEntirely(ctx, connector);
      else if (removed === 'removed' && !conflict)
        await deleteRemoteComposioAccounts([account.connectedAccountId]);
    }),
};
