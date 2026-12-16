import {
  getRequestedPluginOverrides,
  type PluginOverrideKey,
  publishPluginInputSchema,
  publishPluginVersionInputSchema,
} from '@lobechat/types/discover/mcpPublish';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { marketUserInfo, serverDatabase } from '@/libs/trpc/lambda/middleware';
import { isTrustedClientEnabled, type TrustedClientUserInfo } from '@/libs/trusted-client';
import { MarketService } from '@/server/services/market';

import { mapMarketError } from './marketError';

const log = debug('lambda-router:market:mcp');

const httpUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => value.startsWith('http://') || value.startsWith('https://'), {
    message: 'URL must use http or https',
  });

/**
 * Strip ambient workspace scope from Market user identity for personal-account
 * publisher and GitHub-binding operations.
 *
 * Market's `/v1/user/plugins` and `/v1/user/claims` check personal `accountId`
 * ownership, whereas `/connect/github` scopes to the workspace organization when
 * `workspaceId` is signed into the trust token. Dropping `workspaceId` keeps
 * publisher operations consistently bound to the caller's personal account.
 */
export const stripWorkspaceFromMarketUser = (
  userInfo: TrustedClientUserInfo | undefined,
): TrustedClientUserInfo | undefined => {
  if (!userInfo) return undefined;
  const { workspaceId: _workspaceId, ...personalUserInfo } = userInfo;
  return personalUserInfo;
};

/**
 * Market publisher and GitHub-binding operations require a Market identity.
 * A local session alone cannot authenticate a self-hosted server to Market.
 */
export const assertMarketMcpAccess = (ctx: {
  marketAccessToken?: string;
  marketUserInfo?: TrustedClientUserInfo;
  userId?: string | null;
}): void => {
  if (ctx.marketAccessToken) return;
  if (!ctx.userId) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'Sign in to manage Market MCP plugins',
    });
  }

  if (!ctx.marketUserInfo || !isTrustedClientEnabled()) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message:
        'Connect a Market account in LobeHub web settings or ask your administrator to check the Market trusted client configuration.',
    });
  }
};

// Personal-scoped authenticated procedure for Market MCP asset management and GitHub binding.
const marketPersonalProcedure = authedProcedure
  .use(serverDatabase)
  .use(marketUserInfo)
  .use(async ({ ctx, next }) => {
    assertMarketMcpAccess(ctx);

    return next({
      ctx: {
        marketService: new MarketService({
          accessToken: ctx.marketAccessToken,
          userInfo: stripWorkspaceFromMarketUser(ctx.marketUserInfo),
        }),
      },
    });
  });

const assertMarketAppliedOverrides = (requested: PluginOverrideKey[], response: unknown): void => {
  if (requested.length === 0) return;
  const rawApplied = (response as { appliedOverrides?: unknown } | null)?.appliedOverrides;
  const applied = Array.isArray(rawApplied) ? new Set(rawApplied) : new Set();
  const missing = requested.filter((key) => !applied.has(key));
  if (missing.length > 0) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message:
        `Market server did not confirm applying manifest override(s): ${missing.join(', ')}. ` +
        'The Market backend may be running an older version that ignores these fields ' +
        '(other manifest fields may already have been written). Upgrade Market and retry.',
    });
  }
};

export const mcpRouter = router({
  authorizeGithub: marketPersonalProcedure.mutation(async ({ ctx }) => {
    log('authorizeGithub');

    try {
      return await ctx.marketService.authorizeGithubConnect();
    } catch (error) {
      log('Error authorizing GitHub connection: %O', error);
      throw mapMarketError(error, 'Failed to initiate GitHub authorization');
    }
  }),

  claimPlugin: marketPersonalProcedure
    .input(
      z.object({
        identifier: z.string().trim().min(1),
        repositoryUrl: httpUrlSchema.optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      log('claimPlugin input: %O', input);

      try {
        return await ctx.marketService.claimPlugin(input.identifier, {
          repositoryUrl: input.repositoryUrl,
        });
      } catch (error) {
        log('Error claiming plugin: %O', error);
        throw mapMarketError(error, 'Failed to claim MCP plugin');
      }
    }),

  deletePlugin: marketPersonalProcedure
    .input(z.object({ identifier: z.string().trim().min(1) }))
    .mutation(async ({ input, ctx }) => {
      log('deletePlugin input: %O', input);

      try {
        return await ctx.marketService.deletePlugin(input.identifier);
      } catch (error) {
        log('Error deleting plugin: %O', error);
        throw mapMarketError(error, 'Failed to delete MCP plugin');
      }
    }),

  getGithubStatus: marketPersonalProcedure.query(async ({ ctx }) => {
    log('getGithubStatus');

    try {
      return await ctx.marketService.getGithubConnectStatus();
    } catch (error) {
      log('Error checking GitHub connection status: %O', error);
      throw mapMarketError(error, 'Failed to check GitHub connection status');
    }
  }),

  listOwnPlugins: marketPersonalProcedure.query(async ({ ctx }) => {
    log('listOwnPlugins');

    try {
      // Advertise the two mutations on the existing read so a newer CLI can
      // detect an older or rolled-back server before reporting a valid plan.
      return {
        ...(await ctx.marketService.listOwnPlugins()),
        supportsManifestOverrides: true,
        supportsPublishing: true,
      };
    } catch (error) {
      log('Error listing own plugins: %O', error);
      throw mapMarketError(error, 'Failed to list owned MCP plugins');
    }
  }),

  publishPlugin: marketPersonalProcedure
    .input(publishPluginInputSchema)
    .mutation(async ({ input, ctx }) => {
      log('publishPlugin input: %s@%s (%s)', input.identifier, input.version, input.gitUrl);

      try {
        const result = await ctx.marketService.publishPlugin(input);
        assertMarketAppliedOverrides(getRequestedPluginOverrides(input), result);
        return result;
      } catch (error) {
        log('Error publishing plugin: %O', error);
        throw mapMarketError(error, 'Failed to publish MCP plugin');
      }
    }),

  publishPluginVersion: marketPersonalProcedure
    .input(publishPluginVersionInputSchema)
    .mutation(async ({ input, ctx }) => {
      log('publishPluginVersion input: %s@%s', input.identifier, input.data.version);

      try {
        const result = await ctx.marketService.publishPluginVersion(input.identifier, input.data);
        assertMarketAppliedOverrides(getRequestedPluginOverrides(input.data), result);
        return result;
      } catch (error) {
        log('Error publishing plugin version: %O', error);
        throw mapMarketError(error, 'Failed to publish MCP plugin version');
      }
    }),

  revokeGithub: marketPersonalProcedure.mutation(async ({ ctx }) => {
    log('revokeGithub');

    try {
      return await ctx.marketService.revokeGithubConnect();
    } catch (error) {
      log('Error revoking GitHub connection: %O', error);
      throw mapMarketError(error, 'Failed to disconnect GitHub account');
    }
  }),

  updatePluginStatus: marketPersonalProcedure
    .input(
      z.object({
        identifier: z.string().trim().min(1),
        status: z.enum(['published', 'unpublished']),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      log('updatePluginStatus input: %O', input);

      try {
        return await ctx.marketService.updatePluginStatus(input.identifier, input.status);
      } catch (error) {
        log('Error updating plugin status: %O', error);
        throw mapMarketError(error, 'Failed to update MCP plugin status');
      }
    }),
});
