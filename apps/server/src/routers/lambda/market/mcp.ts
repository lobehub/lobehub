import {
  getGithubPublishScopes,
  getRequestedPluginOverrides,
  GITHUB_PRIVATE_REPO_SCOPE,
  GITHUB_PUBLISHER_PROVIDER_ID,
  type PluginOverrideKey,
  publishPluginInputSchema,
  publishPluginVersionInputSchema,
} from '@lobechat/types/discover/mcpPublish';
import { pickTrimmedString, toRecord } from '@lobechat/utils/object';
import { MarketAPIError } from '@lobehub/market-sdk';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { marketUserInfo, serverDatabase } from '@/libs/trpc/lambda/middleware';
import { isTrustedClientEnabled, type TrustedClientUserInfo } from '@/libs/trusted-client';
import { MarketService } from '@/server/services/market';

import { mapMarketError } from './marketError';
import { marketPathParam } from './pathParam';

const log = debug('lambda-router:market:mcp');

const ISOLATED_GITHUB_UNSUPPORTED_MESSAGE =
  'Market does not support isolated GitHub publisher connections yet. Please retry after the Market server is updated.';

const LEGACY_PRIVATE_PUBLISHER_DOWNGRADE_MESSAGE =
  'Your GitHub publisher connection currently includes private repository access (`repo`). Upgrade the LobeHub CLI and run `lh market github connect --private-repos` (or `--force` to downgrade to public-only scopes).';

const hasPrivateRepoScope = (status: unknown): boolean => {
  const connection = toRecord(toRecord(status)?.connection);
  const rawScopes = connection?.scopes;
  const entries =
    typeof rawScopes === 'string' ? [rawScopes] : Array.isArray(rawScopes) ? rawScopes : [];
  return entries
    .filter((entry): entry is string => typeof entry === 'string')
    .flatMap((entry) => entry.split(/[\s,]+/))
    .includes(GITHUB_PRIVATE_REPO_SCOPE);
};

const isMarketProviderNotFound = (error: unknown): boolean =>
  error instanceof MarketAPIError &&
  error.status === 404 &&
  (error.code === 'PROVIDER_NOT_FOUND' || error.code === undefined);

const httpUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => value.startsWith('http://') || value.startsWith('https://'), {
    message: 'URL must use http or https',
  });

const authorizeGithubInputSchema = z
  .object({
    includePrivateRepos: z.boolean().optional(),
  })
  .optional();

const getGithubStatusInputSchema = z
  .object({
    checkHealth: z.boolean().optional(),
  })
  .optional();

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
  authorizeGithub: marketPersonalProcedure
    .input(authorizeGithubInputSchema)
    .mutation(async ({ input, ctx }) => {
      const scopes = getGithubPublishScopes(input?.includePrivateRepos);
      log('authorizeGithub scopes: %O', scopes);

      try {
        // Legacy CLI versions call `authorizeGithub()` with no input. Refuse to
        // silently replace an existing private-repo publisher connection with
        // public-only scopes unless the caller explicitly passes `input`.
        if (input === undefined) {
          const existing = await ctx.marketService.getGithubConnectStatus();
          if (existing.connected && hasPrivateRepoScope(existing)) {
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: LEGACY_PRIVATE_PUBLISHER_DOWNGRADE_MESSAGE,
            });
          }
        }

        const auth = await ctx.marketService.authorizeGithubConnect({ scopes });
        const record = toRecord(auth);
        const authorizationId = pickTrimmedString(record?.authorization_id);
        const provider = pickTrimmedString(record?.provider);
        const returnedScopes = Array.isArray(record?.scopes)
          ? record.scopes.filter((scope): scope is string => typeof scope === 'string')
          : undefined;
        const returnedSet = returnedScopes ? new Set(returnedScopes) : undefined;
        const scopeSetMatches =
          returnedSet !== undefined &&
          returnedSet.size === scopes.length &&
          scopes.every((scope) => returnedSet.has(scope));

        if (provider !== GITHUB_PUBLISHER_PROVIDER_ID || !authorizationId || !scopeSetMatches) {
          throw new TRPCError({
            code: 'PRECONDITION_FAILED',
            message: ISOLATED_GITHUB_UNSUPPORTED_MESSAGE,
          });
        }

        return {
          ...auth,
          authorization_id: authorizationId,
          provider: GITHUB_PUBLISHER_PROVIDER_ID,
          scopes: returnedScopes!,
        };
      } catch (error) {
        log('Error authorizing GitHub connection: %O', error);
        if (error instanceof MarketAPIError && error.status === 404) {
          throw new TRPCError({
            cause: error,
            code: 'PRECONDITION_FAILED',
            message: ISOLATED_GITHUB_UNSUPPORTED_MESSAGE,
          });
        }
        throw mapMarketError(error, 'Failed to initiate GitHub authorization');
      }
    }),

  claimPlugin: marketPersonalProcedure
    .input(
      z.object({
        identifier: marketPathParam,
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
    .input(z.object({ identifier: marketPathParam }))
    .mutation(async ({ input, ctx }) => {
      log('deletePlugin input: %O', input);

      try {
        return await ctx.marketService.deletePlugin(input.identifier);
      } catch (error) {
        log('Error deleting plugin: %O', error);
        throw mapMarketError(error, 'Failed to delete MCP plugin');
      }
    }),

  getGithubStatus: marketPersonalProcedure
    .input(getGithubStatusInputSchema)
    .query(async ({ input, ctx }) => {
      log('getGithubStatus checkHealth: %s', Boolean(input?.checkHealth));

      try {
        const status = await ctx.marketService.getGithubConnectStatus();
        if (input?.checkHealth && status.connected) {
          const health = await ctx.marketService.getGithubConnectHealth();
          const healthError = pickTrimmedString(toRecord(health)?.error);
          return {
            ...status,
            ...(healthError ? { healthError } : {}),
            healthy: health.healthy,
            // Advertise isolated publisher + scoped GitHub auth so newer CLIs refuse
            // to touch the shared Skill `github` connection against an older server.
            supportsIsolatedPublisher: true,
            supportsScopedAuth: true,
          };
        }

        return { ...status, supportsIsolatedPublisher: true, supportsScopedAuth: true };
      } catch (error) {
        log('Error checking GitHub connection status: %O', error);
        if (isMarketProviderNotFound(error)) {
          throw new TRPCError({
            cause: error,
            code: 'PRECONDITION_FAILED',
            message: ISOLATED_GITHUB_UNSUPPORTED_MESSAGE,
          });
        }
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

  refreshPlugin: marketPersonalProcedure
    .input(z.object({ identifier: marketPathParam }))
    .mutation(async ({ input, ctx }) => {
      log('refreshPlugin input: %O', input);

      try {
        return await ctx.marketService.refreshPlugin(input.identifier);
      } catch (error) {
        log('Error refreshing plugin metadata: %O', error);
        throw mapMarketError(error, 'Failed to refresh MCP plugin metadata');
      }
    }),

  revokeGithub: marketPersonalProcedure.mutation(async ({ ctx }) => {
    log('revokeGithub');

    try {
      return await ctx.marketService.revokeGithubConnect();
    } catch (error) {
      log('Error revoking GitHub connection: %O', error);
      if (
        error instanceof MarketAPIError &&
        error.status === 404 &&
        error.code === 'PROVIDER_NOT_FOUND'
      ) {
        throw new TRPCError({
          cause: error,
          code: 'PRECONDITION_FAILED',
          message: ISOLATED_GITHUB_UNSUPPORTED_MESSAGE,
        });
      }
      throw mapMarketError(error, 'Failed to disconnect GitHub account');
    }
  }),

  // Dedicated procedure absent on older servers so a rolling-deploy hop after
  // `getGithubStatus` cannot hit legacy `revokeGithub` and delete the shared Skill row.
  revokeGithubPublisher: marketPersonalProcedure.mutation(async ({ ctx }) => {
    log('revokeGithubPublisher');

    try {
      return await ctx.marketService.revokeGithubConnect();
    } catch (error) {
      log('Error revoking GitHub publisher connection: %O', error);
      if (
        error instanceof MarketAPIError &&
        error.status === 404 &&
        error.code === 'PROVIDER_NOT_FOUND'
      ) {
        throw new TRPCError({
          cause: error,
          code: 'PRECONDITION_FAILED',
          message: ISOLATED_GITHUB_UNSUPPORTED_MESSAGE,
        });
      }
      throw mapMarketError(error, 'Failed to disconnect GitHub publisher account');
    }
  }),

  updatePluginStatus: marketPersonalProcedure
    .input(
      z.object({
        identifier: marketPathParam,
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
