import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { router } from '@/libs/trpc/lambda';
import { TopicReferenceService } from '@/server/services/topicReference';

import { topicProcedure } from './procedures';

export const contextRouter = router({
  getTopicTitle: topicProcedure
    .input(z.object({ topicId: z.string() }))
    .query(async ({ input, ctx }) => {
      // `findTopic` returns only topics the caller may view (it applies `canViewTopic`).
      const topic = await new TopicReferenceService(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      ).findTopic(input.topicId);
      if (!topic) throw new TRPCError({ code: 'NOT_FOUND' });

      return { title: topic.title };
    }),
});
