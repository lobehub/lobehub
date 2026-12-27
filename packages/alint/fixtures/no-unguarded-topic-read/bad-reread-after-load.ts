import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { router } from '@/libs/trpc/lambda';

import { assertCanViewTopicTargets } from '../_helpers/conversationResourceGuard';
import { guardCtx, topicProcedure } from './procedures';

export const filesRouter = router({
  getTopicFiles: topicProcedure
    .input(z.object({ topicId: z.string() }))
    .query(async ({ input, ctx }) => {
      const topic = await ctx.topicModel.findOwnTopicById(input.topicId);
      if (!topic) throw new TRPCError({ code: 'NOT_FOUND' });
      // alint-expect
      await assertCanViewTopicTargets(guardCtx(ctx), [input.topicId]);

      return ctx.fileModel.findByTopicId(topic.id);
    }),
});
