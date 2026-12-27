// Fixture: a router answers 500 for outcomes it checked itself — a missing row,
// a version conflict and an out-of-credits check.
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';

const documentProcedure = authedProcedure.use(serverDatabase);

export const documentRouter = router({
  publish: documentProcedure
    .input(z.object({ expectedVersion: z.number().int(), id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const document = await ctx.documentModel.findById(input.id);
      if (!document) {
        // alint-expect
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Document not found' });
      }

      if (document.version !== input.expectedVersion) {
        // alint-expect
        throw new Error(`Document ${input.id} changed since version ${input.expectedVersion}`);
      }

      const balance = await ctx.budgetService.getBalance(ctx.userId);
      if (balance.credits <= 0) {
        // alint-expect
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Insufficient credits to publish',
        });
      }

      return ctx.documentModel.publish(input.id);
    }),
});
