import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { z } from 'zod';

import { publicProcedure, router } from '@/libs/trpc/lambda';
import { marketUserInfo, serverDatabase } from '@/libs/trpc/lambda/middleware';
import { MarketService } from '@/server/services/market';
import { SkillSorts } from '@/types/discover';

import { mapMarketError } from './marketError';
import { marketPathParam } from './pathParam';

const log = debug('lambda-router:market:skill');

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

export const skillRouter = router({
  getSkillCategories: marketProcedure
    .input(
      z
        .object({
          locale: z.string().optional(),
          q: z.string().optional(),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      log('getSkillCategories input: %O', input);

      try {
        return await ctx.marketService.getSkillCategories(input);
      } catch (error) {
        log('Error fetching skill categories: %O', error);
        throw mapMarketError(error, 'Failed to fetch skill categories');
      }
    }),

  getSkillComments: marketProcedure
    .input(
      z.object({
        identifier: marketPathParam,
        order: z.enum(['asc', 'desc']).optional(),
        page: z.number().optional(),
        pageSize: z.number().optional(),
        sort: z.enum(['createdAt', 'upvotes']).optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      log('getSkillComments input: %O', input);

      try {
        const { identifier, ...params } = input;
        return await ctx.marketService.getSkillComments(identifier, params);
      } catch (error) {
        log('Error fetching skill comments: %O', error);
        throw mapMarketError(error, 'Failed to fetch skill comments');
      }
    }),

  getSkillDetail: marketProcedure
    .input(
      z.object({
        identifier: marketPathParam,
        locale: z.string().optional(),
        version: marketPathParam.optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      log('getSkillDetail input: %O', input);

      try {
        // Keep this path lean: it also backs per-skill icon/metadata lookups
        // (e.g. the chat tools panel renders one detail query per installed
        // skill), so it must stay a single upstream request. Related skills
        // are composed client-side from getSkillList (useFetchRelatedSkills).
        const detail = await ctx.marketService.getSkillDetail(input.identifier, {
          locale: input.locale,
          version: input.version,
        });

        return {
          ...detail,
          downloadUrl: ctx.marketService.getSkillDownloadUrl(input.identifier, input.version),
        };
      } catch (error) {
        log('Error fetching skill detail: %O', error);
        throw mapMarketError(error, 'Failed to fetch skill detail');
      }
    }),

  getSkillList: marketProcedure
    .input(
      z
        .object({
          category: z.string().optional(),
          locale: z.string().optional(),
          order: z.enum(['asc', 'desc']).optional(),
          page: z.number().optional(),
          pageSize: z.number().optional(),
          q: z.string().optional(),
          sort: z.nativeEnum(SkillSorts).optional(),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      log('getSkillList input: %O', input);

      // Market requires a caller identity for the skill list. With no LobeHub
      // session and no Market token we would send an anonymous request, and
      // Market's 401 must stay a 500 in mapMarketError (it usually means our
      // server credentials are broken). The caller is simply not signed in, so
      // say so before calling Market; a 401 also stops client retries.
      if (!ctx.userId && !ctx.marketAccessToken) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in to browse Market skills' });
      }

      try {
        return await ctx.marketService.searchSkill(input ?? {});
      } catch (error) {
        log('Error fetching skill list: %O', error);
        throw mapMarketError(error, 'Failed to fetch skill list');
      }
    }),

  getSkillRatingDistribution: marketProcedure
    .input(z.object({ identifier: marketPathParam }))
    .query(async ({ input, ctx }) => {
      log('getSkillRatingDistribution input: %O', input);

      try {
        return await ctx.marketService.getSkillRatingDistribution(input.identifier);
      } catch (error) {
        log('Error fetching skill rating distribution: %O', error);
        throw mapMarketError(error, 'Failed to fetch skill rating distribution');
      }
    }),
});
