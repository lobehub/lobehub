import { z } from 'zod';

import { router } from '@/libs/trpc/lambda';

import { canViewTopic } from '../_helpers/conversationResourceGuard';
import { guardCtx, topicProcedure } from './procedures';

export const queryRouter = router({
  getTopicDetail: topicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input, ctx }) => {
      const topic = await ctx.topicModel.findOwnTopicById(input.id);
      // A topic the caller may not view reads as missing.
      if (!topic || !(await canViewTopic(guardCtx(ctx), topic))) return null;
      return topic;
    }),
});
