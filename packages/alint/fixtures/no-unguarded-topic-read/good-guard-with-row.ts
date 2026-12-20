import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { router } from '@/libs/trpc/lambda';

import { assertCanUseTopicTargets } from '../_helpers/conversationResourceGuard';
import { guardCtx, topicProcedure } from './procedures';

export const updateRouter = router({
  renameTopic: topicProcedure
    .input(z.object({ id: z.string(), title: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const topic = await ctx.topicModel.findOwnTopicById(input.id);
      if (!topic) throw new TRPCError({ code: 'NOT_FOUND' });
      // The loaded row goes to the guard, so the topic is read once.
      await assertCanUseTopicTargets(guardCtx(ctx), [topic]);

      return ctx.topicModel.update(topic.id, { title: input.title });
    }),
});
