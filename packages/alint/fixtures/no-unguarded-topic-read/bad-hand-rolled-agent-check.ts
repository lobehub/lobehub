import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { router } from '@/libs/trpc/lambda';
import { assertCanPerformResourceAction } from '@/server/services/resourcePermission';

import { topicProcedure } from './procedures';

export const summaryRouter = router({
  getTopicSummary: topicProcedure
    .input(z.object({ topicId: z.string() }))
    .query(async ({ input, ctx }) => {
      const topic = await ctx.topicModel.findById(input.topicId);
      if (!topic) throw new TRPCError({ code: 'NOT_FOUND' });

      if (topic.agentId && ctx.workspaceId) {
        // alint-expect
        await assertCanPerformResourceAction({
          action: 'view',
          db: ctx.serverDB,
          resourceId: topic.agentId,
          resourceType: 'agent',
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
      }

      return { summary: topic.historySummary, title: topic.title };
    }),
});
