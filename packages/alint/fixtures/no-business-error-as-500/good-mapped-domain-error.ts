// Fixture: a service throws named domain errors and the procedure maps every one
// of them to a 4xx before anything reaches the generic fallback.
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { aiAgentWriteProcedure, router } from '@/libs/trpc/lambda';

export class ApprovalTargetMismatchError extends Error {
  constructor(operationId: string) {
    super(`Approval targets do not match the authoritative parked operation ${operationId}`);
    this.name = 'ApprovalTargetMismatchError';
  }
}

export class TopicBusyError extends Error {
  constructor(topicId: string) {
    super(`Topic ${topicId} remained busy while starting operation`);
    this.name = 'TopicBusyError';
  }
}

const toInterventionTRPCError = (error: unknown) => {
  if (error instanceof ApprovalTargetMismatchError || error instanceof TopicBusyError) {
    return new TRPCError({ cause: error, code: 'CONFLICT', message: error.message });
  }
  return error;
};

export const interventionRouter = router({
  resolveBySource: aiAgentWriteProcedure
    .input(z.object({ batchId: z.string(), operationId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const topic = await ctx.topicModel.findByOperation(input.operationId);
      if (!topic) throw new TRPCError({ code: 'NOT_FOUND', message: 'Operation not found' });

      return ctx.aiAgentService.resolveBySource(input).catch((error: unknown) => {
        throw toInterventionTRPCError(error);
      });
    }),
});
