import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { MessageModel } from '@/database/models/message';
import { GoalSearchRepo } from '@/database/repositories/goalSearch';
import { TaskSearchRepo } from '@/database/repositories/taskSearch';
import { router } from '@/libs/trpc/lambda';
import { resolveMarketUserContext, serverDatabase } from '@/libs/trpc/lambda/middleware';
import { DiscoverService } from '@/server/services/discover';
import { createFtsSearchRepo } from '@/server/services/ftsSearch';
import { RECALL_MAX_LIMIT_PER_TYPE, RECALL_TYPES, RecallService } from '@/server/services/recall';

import { getRestrictedKnowledgeBaseIds } from './_helpers/knowledgeBaseAccess';
import { filterViewableMessageRows } from './_helpers/messageReadGuard';

const MARKETPLACE_SEARCH_TYPES = new Set(['communityAgent', 'mcp', 'plugin']);

/**
 * The Market API rejects `pageSize` above 40 with `Invalid query parameters`.
 * The command menu's typed view asks for 50 per type, which made MCP searches
 * silently empty and community agent searches fail, so cap the MCP and community
 * agent calls. Plugin search pages the locally loaded legacy catalog and keeps the
 * requested limit.
 */
const MARKET_API_MAX_PAGE_SIZE = 40;

/**
 * Calculate relevance score for marketplace items
 * 1 = exact match, 2 = prefix match, 3 = contains match
 */
function calculateMarketplaceRelevance(query: string, title: string): number {
  const lowerQuery = query.toLowerCase().trim();
  const lowerTitle = title.toLowerCase();

  if (lowerTitle === lowerQuery) return 1;
  if (lowerTitle.startsWith(lowerQuery)) return 2;
  if (lowerTitle.includes(lowerQuery)) return 3;
  return 4;
}

/**
 * Whether a query input reaches the marketplace at all. Untyped searches
 * include the marketplace by default (CLI and other callers rely on it);
 * latency-sensitive callers such as the command menu opt out with
 * `includeMarketplace: false` to keep the aggregate response DB-only.
 */
const wantsMarketplace = (input?: { includeMarketplace?: unknown; type?: unknown }) => {
  const type = typeof input?.type === 'string' ? input.type : undefined;
  if (type) return MARKETPLACE_SEARCH_TYPES.has(type);
  return input?.includeMarketplace !== false;
};

const searchProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const rawInput = (await opts.getRawInput()) as
    { includeMarketplace?: unknown; type?: unknown } | undefined;
  // Marketplace identity is only needed when the marketplace will be queried;
  // DB-only searches skip the extra auth round-trip.
  const marketContext = wantsMarketplace(rawInput)
    ? await resolveMarketUserContext(ctx)
    : { marketAccessToken: undefined, marketUserInfo: undefined };

  return opts.next({
    ctx: {
      discoverService: new DiscoverService({
        accessToken: marketContext.marketAccessToken ?? ctx.marketAccessToken,
        userInfo: marketContext.marketUserInfo,
      }),
    },
  });
});

/** Memoizes an async factory so concurrent callers share one initialization. */
const once = <T>(load: () => Promise<T>) => {
  let pending: Promise<T> | undefined;
  return () => (pending ??= load());
};

/** Recall is DB-only, so it skips the marketplace identity lookup entirely. */
const recallProcedure = wsCompatProcedure.use(serverDatabase);

/**
 * The unified search router for all entities in the database.
 *
 * Can specify the type of entity to search for.
 */
export const searchRouter = router({
  query: searchProcedure
    .input(
      z.object({
        agentId: z.string().optional(),
        /**
         * Whether an untyped search also queries the marketplace (default
         * true). The command menu passes false: its aggregate response used to
         * gate on the slowest of three remote marketplace round-trips on every
         * keystroke. Ignored when `type` is set — an explicit marketplace type
         * always queries the marketplace, other types never do.
         */
        includeMarketplace: z.boolean().optional(),
        /**
         * Whether an untyped search also returns goals (default false). The
         * command menu and the CLI opt in. `type: 'goal'` always searches goals.
         */
        includeGoals: z.boolean().optional(),
        limitPerType: z.number().optional(),
        locale: z.string().optional(),
        offset: z.number().optional(),
        query: z.string(),
        sort: z.enum(['recent', 'relevance']).optional(),
        timeRange: z
          .object({
            end: z.coerce.date().optional(),
            field: z.enum(['createdAt', 'updatedAt']).default('updatedAt'),
            start: z.coerce.date().optional(),
          })
          .optional(),
        type: z
          .enum([
            'agent',
            'chatGroup',
            'topic',
            'file',
            'folder',
            'message',
            'page',
            'memory',
            'mcp',
            'plugin',
            'communityAgent',
            'knowledgeBase',
            'task',
            'goal',
          ])
          .optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const { query, type, limitPerType = 5, locale } = input;
      const marketApiPageSize = Math.min(limitPerType, MARKET_API_MAX_PAGE_SIZE);

      // Early return for empty query
      if (!query || query.trim() === '') return [];

      // Build search promises based on type filter
      const searchPromises: Promise<any>[] = [];

      // Database searches (agent, topic, file, folder, message, page, memory)
      if (
        !type ||
        [
          'agent',
          'chatGroup',
          'topic',
          'file',
          'folder',
          'message',
          'page',
          'memory',
          'knowledgeBase',
        ].includes(type)
      ) {
        // Restricted (member No-access) KBs and their linked files/folders/
        // pages must not be discoverable through unified search either —
        // mirror the library-list filter. Only the KB-adjacent types consume
        // the exclusion, so other typed searches skip the extra lookups on
        // this debounced search-as-you-type path.
        const needsKbExclusion =
          !type || ['file', 'folder', 'knowledgeBase', 'page'].includes(type);
        const [excludeKnowledgeBaseIds, ftsSearchRepo] = await Promise.all([
          needsKbExclusion ? getRestrictedKnowledgeBaseIds(ctx) : [],
          createFtsSearchRepo({
            db: ctx.serverDB,
            userId: ctx.userId,
            usage: 'unified_search',
            workspaceId: ctx.workspaceId ?? undefined,
          }),
        ]);
        searchPromises.push(ftsSearchRepo.search({ ...input, excludeKnowledgeBaseIds }));
      }

      // Tasks are not in the full-text index; look them up by identifier/name.
      if (!type || type === 'task') {
        searchPromises.push(
          new TaskSearchRepo(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined).search({
            endDate: input.timeRange?.end,
            limit: limitPerType,
            query,
            startDate: input.timeRange?.start,
          }),
        );
      }

      // Goals are not in the full-text index either; untyped searches opt in.
      if (type === 'goal' || (!type && input.includeGoals)) {
        searchPromises.push(
          new GoalSearchRepo(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined).search({
            endDate: input.timeRange?.end,
            limit: limitPerType,
            query,
            startDate: input.timeRange?.start,
          }),
        );
      }

      // Marketplace searches: see `includeMarketplace` on the input schema —
      // untyped searches include them by default, the command menu opts out.
      const marketplaceEnabled = wantsMarketplace(input);

      if (marketplaceEnabled && (!type || type === 'mcp')) {
        searchPromises.push(
          ctx.discoverService
            .getMcpList({
              locale,
              pageSize: marketApiPageSize,
              q: query,
            })
            .then((response) =>
              response.items.slice(0, limitPerType).map((item: any) => ({
                author:
                  typeof item.author === 'string' ? item.author : item.author?.name || 'Unknown',
                avatar: item.avatar || item.icon || null,
                category: item.category || null,
                connectionType: item.connectionType || null,
                createdAt: new Date(item.createdAt || Date.now()),
                description: item.description || null,
                id: item.identifier,
                identifier: item.identifier,
                installCount: item.installCount || null,
                isFeatured: item.isFeatured || null,
                isValidated: item.isValidated || null,
                relevance: calculateMarketplaceRelevance(
                  query,
                  (item.name || item.title || item.identifier) as string,
                ),
                tags: item.tags || null,
                title: (item.name || item.title || item.identifier) as string,
                type: 'mcp' as const,
                updatedAt: new Date(item.updatedAt || Date.now()),
              })),
            )
            .catch(() => []),
        );
      }

      if (marketplaceEnabled && (!type || type === 'plugin')) {
        searchPromises.push(
          ctx.discoverService
            .getPluginList({
              locale,
              pageSize: limitPerType,
              q: query,
            })
            .then((response) =>
              response.items.slice(0, limitPerType).map((item: any) => ({
                author:
                  typeof item.author === 'string' ? item.author : item.author?.name || 'Unknown',
                avatar: item.avatar || null,
                category: item.category || null,
                createdAt: new Date(item.createdAt || Date.now()),
                description: item.description || null,
                id: item.identifier,
                identifier: item.identifier,
                relevance: calculateMarketplaceRelevance(
                  query,
                  (item.title || item.identifier) as string,
                ),
                tags: item.tags || null,
                title: (item.title || item.identifier) as string,
                type: 'plugin' as const,
                updatedAt: new Date(item.updatedAt || Date.now()),
              })),
            )
            .catch(() => []),
        );
      }

      if (marketplaceEnabled && (!type || type === 'communityAgent')) {
        searchPromises.push(
          ctx.discoverService
            .getAssistantList(
              {
                includeAgentGroup: true,
                locale,
                pageSize: marketApiPageSize,
                q: query,
              },
              { throwOnError: type === 'communityAgent' },
            )
            .then((response) =>
              response.items.slice(0, limitPerType).map((item: any) => ({
                author:
                  typeof item.author === 'string' ? item.author : item.author?.name || 'Unknown',
                avatar: item.avatar || null,
                createdAt: new Date(item.createdAt || Date.now()),
                description: item.description || null,
                homepage: item.homepage || null,
                id: item.identifier,
                identifier: item.identifier,
                relevance: calculateMarketplaceRelevance(
                  query,
                  (item.title || item.identifier) as string,
                ),
                tags: item.tags || null,
                title: (item.title || item.identifier) as string,
                type: 'communityAgent' as const,
                updatedAt: new Date(item.updatedAt || Date.now()),
              })),
            )
            .catch((error) => {
              if (type !== 'communityAgent') return [];

              console.error('[search:communityAgent]', error);
              throw new TRPCError({
                cause: error,
                code: 'INTERNAL_SERVER_ERROR',
                message: 'Marketplace agent search is currently unavailable',
              });
            }),
        );
      }

      // Execute searches in parallel and merge results
      const results = await Promise.all(searchPromises);

      // Results arrive pre-ordered per type (DB types from FtsSearchRepo with
      // topics/messages by recency, marketplace types from the discover service).
      // The command palette groups results by type, so we keep each source's order
      // instead of re-sorting the merged list by relevance.
      return results.flat();
    }),

  /**
   * History recall for agents and the CLI: messages, topics, goals and pages
   * matching a query inside an optional time window, grouped by type. Never
   * reaches the marketplace.
   */
  recall: recallProcedure
    .input(
      z.object({
        endDate: z.coerce.date().optional(),
        exact: z.boolean().optional(),
        includeAutomatedPrompts: z.boolean().optional(),
        limitPerType: z.number().int().min(1).max(RECALL_MAX_LIMIT_PER_TYPE).optional(),
        query: z.string(),
        startDate: z.coerce.date().optional(),
        types: z.array(z.enum(RECALL_TYPES)).optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const workspaceId = ctx.workspaceId ?? undefined;
      // Dependencies resolve on first use, so a goal-only recall never needs
      // the full-text provider (or the restricted-KB lookup) to be available.
      const entitySearch = once(async () => {
        const [excludeKnowledgeBaseIds, repo] = await Promise.all([
          getRestrictedKnowledgeBaseIds(ctx),
          createFtsSearchRepo({
            db: ctx.serverDB,
            userId: ctx.userId,
            usage: 'unified_search',
            workspaceId,
          }),
        ]);
        return { excludeKnowledgeBaseIds, repo };
      });
      const messageModel = once(
        async () =>
          new MessageModel(
            ctx.serverDB,
            ctx.userId,
            workspaceId,
            await createFtsSearchRepo({
              db: ctx.serverDB,
              userId: ctx.userId,
              usage: 'message_search',
              workspaceId,
            }),
          ),
      );
      const goalSearchRepo = new GoalSearchRepo(ctx.serverDB, ctx.userId, workspaceId);

      return new RecallService({
        searchEntities: async (options) => {
          const { excludeKnowledgeBaseIds, repo } = await entitySearch();
          return repo.search({ ...options, excludeKnowledgeBaseIds });
        },
        searchGoals: goalSearchRepo.search,
        searchMessages: async (params) => {
          const result = await (await messageModel()).searchByKeyword(params);
          // Workspace ownership matches every member's messages; keep the
          // conversations the caller may view.
          const items = await filterViewableMessageRows(
            { db: ctx.serverDB, userId: ctx.userId, workspaceId },
            result.items,
          );
          return { ...result, items };
        },
      }).recall(input);
    }),
});
