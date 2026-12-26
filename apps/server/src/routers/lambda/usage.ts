import { z } from 'zod';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { getAgentProfileStats } from '@/database/models/agentOperationProfileStats';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { redisService } from '@/server/services/redis';
import { UsageRecordService } from '@/server/services/usage';

const usageProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  return opts.next({
    ctx: {
      usageRecordService: new UsageRecordService(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      ),
    },
  });
});

export const usageRouter = router({
  /**
   * Lifetime figures for an agent's profile page: total tokens, delivered tasks, mean
   * task time and tokens, and a year of daily tokens. Scoped like every other usage
   * read, so an agent outside the caller's scope reads as one that never ran.
   */
  getAgentProfileStats: usageProcedure
    .input(z.object({ agentId: z.string() }))
    .query(async ({ ctx, input }) => {
      const workspaceId = ctx.workspaceId ?? undefined;
      return redisService.agentStats.rememberProfile(
        { agentId: input.agentId, userId: ctx.userId, workspaceId },
        () =>
          getAgentProfileStats(ctx.serverDB, { userId: ctx.userId, workspaceId }, input.agentId),
      );
    }),

  getAgentUsageStats: usageProcedure
    .input(
      z.object({
        agentId: z.string(),
        endAt: z.string(),
        granularity: z.enum(['day', 'week']).default('day'),
        startAt: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      return await ctx.usageRecordService.getAgentUsageStats(
        input.agentId,
        input.startAt,
        input.endAt,
        input.granularity,
      );
    }),

  findAndGroupByDateRange: usageProcedure
    .input(
      z.object({
        agentId: z.string().optional(),
        endAt: z.string(),
        startAt: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      return await ctx.usageRecordService.findAndGroupByDateRange(
        input.startAt,
        input.endAt,
        input.agentId,
      );
    }),

  findAndGroupByDay: usageProcedure
    .input(
      z.object({
        agentId: z.string().optional(),
        mo: z.string().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      return await ctx.usageRecordService.findAndGroupByDay(input.mo, input.agentId);
    }),

  findByMonth: usageProcedure
    .input(
      z.object({
        agentId: z.string().optional(),
        mo: z.string().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      return await ctx.usageRecordService.findByMonth(input.mo, input.agentId);
    }),
});
