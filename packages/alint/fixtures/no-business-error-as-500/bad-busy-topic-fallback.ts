// Fixture: a procedure maps the busy-topic error to CONFLICT only on one path;
// on the superseding path the same conflict falls through to INTERNAL_SERVER_ERROR
// (production logs 2026-12-11: "Topic … remained busy while starting operation …" answered as 500).
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { aiAgentWriteProcedure, router } from '@/libs/trpc/lambda';
import { TopicStartReservationError } from '@/server/services/aiAgent/topicStartReservation';

export const startRouter = router({
  startRun: aiAgentWriteProcedure
    .input(
      z.object({
        prompt: z.string(),
        supersedeLiveRun: z.boolean().default(true),
        topicId: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.aiAgentService.startTopicRun(input);
      } catch (error: any) {
        if (error instanceof TRPCError) throw error;

        // alint-expect
        if (!input.supersedeLiveRun && error instanceof TopicStartReservationError) {
          throw new TRPCError({
            cause: error,
            code: 'CONFLICT',
            message: 'The conversation is busy with a running turn; queue the message behind it.',
          });
        }

        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to start run: ${error.message}`,
        });
      }
    }),
});
