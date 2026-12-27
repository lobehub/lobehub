import { hasApiKeyScope, isFullAccessApiKey } from '@lobechat/const/apiKeyScope';
import type { SearchQuery } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { getServerDB } from '@/database/core/db-adaptor';
import { authedProcedure, router } from '@/libs/trpc/lambda';
import { trpc } from '@/libs/trpc/lambda/init';
import { SearchService } from '@/server/services/search';
import { getUserChannelPreferences } from '@/server/services/search/userChannels';

// This surface executes external search/crawl providers and spends server-side
// search quota — unlike the lambda `search` namespace (app content search),
// which shares the same `search.*` paths, so the generic path-based guard
// cannot tell them apart. Gate it here: restricted keys need `model:invoke`.
const requireModelInvokeForRestrictedKeys = trpc.middleware(async ({ ctx, next }) => {
  const scopes = (ctx as { apiKeyScopes?: string[] | null }).apiKeyScopes;

  if (
    scopes !== undefined &&
    !isFullAccessApiKey(scopes) &&
    !hasApiKeyScope(scopes, 'model:invoke')
  ) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: "This API key cannot use external search: missing required scope 'model:invoke'.",
    });
  }

  return next();
});

const searchProcedure = authedProcedure.use(requireModelInvokeForRestrictedKeys);

export const SEARCH_IMAGE_BASE64_MAX_LENGTH = 16 * 1024 * 1024;

const searchImageRegionSchema = z
  .object({
    x_max: z.number().min(0).max(1).optional(),
    x_min: z.number().min(0).max(1).optional(),
    y_max: z.number().min(0).max(1).optional(),
    y_min: z.number().min(0).max(1).optional(),
  })
  .refine(
    (region) => {
      const xMin = region.x_min ?? 0;
      const xMax = region.x_max ?? 1;
      const yMin = region.y_min ?? 0;
      const yMax = region.y_max ?? 1;
      return xMax > xMin && yMax > yMin;
    },
    { message: 'image.region requires x_max > x_min and y_max > y_min' },
  );

const searchImageUrlSchema = z
  .string()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), {
    message: 'image.url must use http or https',
  })
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return !parsed.username && !parsed.password;
      } catch {
        return false;
      }
    },
    { message: 'image.url must not contain credentials' },
  );

const searchImageSchema = z
  .object({
    base64: z
      .string()
      .max(SEARCH_IMAGE_BASE64_MAX_LENGTH, {
        message: 'image.base64 exceeds the 16 MB limit',
      })
      .regex(/^[A-Za-z0-9+/=\s]*$/, { message: 'image.base64 must be valid base64' })
      .optional(),
    region: searchImageRegionSchema.optional(),
    url: searchImageUrlSchema.optional(),
  })
  .refine((image) => Boolean(image.url || image.base64?.trim()), {
    message: 'image requires either url or base64',
  });

const webSearchInputSchema = z.object({
  query: z.string(),
  searchCategories: z.array(z.string()).optional(),
  searchEngines: z.array(z.string()).optional(),
  searchTimeRange: z.string().optional(),
});

const webSearchWithImageInputSchema = webSearchInputSchema.extend({
  image: searchImageSchema,
  query: z.string().optional(),
});

/**
 * Build a per-request search service seeded with the caller's ordered channel
 * preferences (search providers / crawler impls).
 *
 * The per-user preference read is optional: deployments (or local/dev mode)
 * with search/crawler env but no server database must keep web search usable.
 * `getServerDB()` throws when `KEY_VAULTS_SECRET` / `DATABASE_URL` are unset, so
 * we guard it here — a missing or failing database degrades to the server
 * default channel order rather than making the whole search path DB-required.
 */
const createUserSearchService = async (userId: string) => {
  let userChannels;
  try {
    const serverDB = await getServerDB();
    userChannels = await getUserChannelPreferences(serverDB, userId);
  } catch {
    // No server database configured — fall back to the server default order.
  }
  return new SearchService({ userChannels });
};

const runWebSearch = async (userId: string, input: SearchQuery) => {
  const searchService = await createUserSearchService(userId);
  return searchService.webSearch(input);
};

export const searchRouter = router({
  crawlPages: searchProcedure
    .input(
      z.object({
        impls: z
          .enum([
            'browserless',
            'deepseek',
            'exa',
            'firecrawl',
            'jina',
            'naive',
            'search1api',
            'tavily',
          ])
          .array()
          .optional(),
        urls: z.string().array(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const searchService = await createUserSearchService(ctx.userId);
      return searchService.crawlPages(input);
    }),

  /**
   * Server-enabled search providers / crawler impls in env default order, so
   * the client can render a channel-ordering picker. This only reads env config
   * and never touches the database.
   */
  getAvailableChannels: searchProcedure.query(() => SearchService.getAvailableChannels()),

  query: searchProcedure
    .input(
      z.object({
        optionalParams: z
          .object({
            searchCategories: z.array(z.string()).optional(),
            searchEngines: z.array(z.string()).optional(),
            searchTimeRange: z.string().optional(),
          })
          .optional(),
        query: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const searchService = await createUserSearchService(ctx.userId);
      return await searchService.query(input.query, input.optionalParams);
    }),

  webSearch: searchProcedure.input(webSearchInputSchema).query(async ({ ctx, input }) => {
    return runWebSearch(ctx.userId, input);
  }),

  /**
   * Image searches may carry large base64 payloads, which do not fit in a GET
   * URL. Keep the legacy GET `webSearch` contract intact and use POST only for
   * requests that include a reference image.
   */
  webSearchWithImage: searchProcedure
    .input(webSearchWithImageInputSchema)
    .mutation(async ({ ctx, input }) => {
      return runWebSearch(ctx.userId, { ...input, query: input.query ?? '' });
    }),
});
