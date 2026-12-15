import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { z } from 'zod';

import { publicProcedure, router } from '@/libs/trpc/lambda';
import { marketUserInfo, serverDatabase } from '@/libs/trpc/lambda/middleware';
import { isTrustedClientEnabled, type TrustedClientUserInfo } from '@/libs/trusted-client';
import { MarketService } from '@/server/services/market';

import { mapMarketError } from './marketError';

const log = debug('lambda-router:market:mcp');

export const MCP_LIST_SORTS = [
  'commentCount',
  'createdAt',
  'githubUpdateAt',
  'installCount',
  'isFeatured',
  'isValidated',
  'ratingAverage',
  'ratingCount',
  'recommended',
  'relevance',
  'stars',
  'updatedAt',
] as const;

export const MCP_CONNECTION_TYPES = ['http', 'sse', 'stdio'] as const;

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
 * The Market list and user-attributed writes require a Market identity.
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
      message: 'Sign in to browse Market MCP plugins',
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

// Public procedure with optional user info for trusted client token
const marketProcedure = publicProcedure
  .use(serverDatabase)
  .use(marketUserInfo)
  .use(async ({ ctx, next }) => {
    return next({
      ctx: {
        marketService: new MarketService({
          accessToken: ctx.marketAccessToken,
          userInfo: ctx.marketUserInfo,
        }),
      },
    });
  });

export const mcpRouter = router({
  getMcpCategories: marketProcedure
    .input(
      z
        .object({
          locale: z.string().optional(),
          q: z.string().optional(),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      log('getMcpCategories input: %O', input);

      try {
        return await ctx.marketService.getMcpCategories(input);
      } catch (error) {
        log('Error fetching mcp categories: %O', error);
        throw mapMarketError(error, 'Failed to fetch MCP categories');
      }
    }),

  getMcpComments: marketProcedure
    .input(
      z.object({
        identifier: z.string().min(1),
        order: z.enum(['asc', 'desc']).optional(),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
        sort: z.enum(['createdAt', 'upvotes']).optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      log('getMcpComments input: %O', input);

      try {
        const { identifier, ...params } = input;
        return await ctx.marketService.getMcpComments(identifier, params);
      } catch (error) {
        log('Error fetching mcp comments: %O', error);
        throw mapMarketError(error, 'Failed to fetch MCP comments');
      }
    }),

  getMcpDetail: marketProcedure
    .input(
      z.object({
        identifier: z.string().min(1),
        locale: z.string().optional(),
        version: z.string().optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      log('getMcpDetail input: %O', input);

      try {
        return await ctx.marketService.getMcpDetail(input.identifier, {
          locale: input.locale,
          version: input.version,
        });
      } catch (error) {
        log('Error fetching mcp detail: %O', error);
        throw mapMarketError(error, 'Failed to fetch MCP detail');
      }
    }),

  getMcpList: marketProcedure
    .input(
      z
        .object({
          category: z.string().optional(),
          connectionType: z.enum(MCP_CONNECTION_TYPES).optional(),
          locale: z.string().optional(),
          order: z.enum(['asc', 'desc']).optional(),
          page: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(1).max(100).optional(),
          q: z.string().optional(),
          sort: z.enum(MCP_LIST_SORTS).optional(),
          tags: z.string().optional(),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      log('getMcpList input: %O', input);

      assertMarketMcpAccess(ctx);

      try {
        return await ctx.marketService.searchMcp(input ?? {});
      } catch (error) {
        log('Error fetching mcp list: %O', error);
        throw mapMarketError(error, 'Failed to fetch MCP list');
      }
    }),

  getMcpRatingDistribution: marketProcedure
    .input(z.object({ identifier: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      log('getMcpRatingDistribution input: %O', input);

      try {
        return await ctx.marketService.getMcpRatingDistribution(input.identifier);
      } catch (error) {
        log('Error fetching mcp rating distribution: %O', error);
        throw mapMarketError(error, 'Failed to fetch MCP rating distribution');
      }
    }),
});
