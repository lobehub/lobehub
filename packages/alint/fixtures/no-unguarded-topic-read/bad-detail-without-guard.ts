import { z } from 'zod';

import { router } from '@/libs/trpc/lambda';

import { topicProcedure } from './procedures';

export const queryRouter = router({
  getTopicDetail: topicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input, ctx }) => {
      // alint-expect
      const topic = await ctx.topicModel.findOwnTopicById(input.id);
      if (!topic) return null;
      return topic;
    }),
});
