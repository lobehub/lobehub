// Fixture: real server faults stay 500 — a write that returned nothing, missing
// server configuration, an impossible state, and the last-resort catch fallback
// after the known domain errors are mapped.
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { HumanApprovalAlreadyResolvedError } from '@/server/services/aiAgent/errors';

const exportProcedure = authedProcedure.use(serverDatabase);

export const exportRouter = router({
  createExport: exportProcedure
    .input(z.object({ format: z.enum(['json', 'markdown']), topicId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (!process.env.EXPORT_BUCKET) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Export storage is not configured',
        });
      }

      try {
        const [job] = await ctx.exportModel.create({
          format: input.format,
          topicId: input.topicId,
        });
        if (!job) throw new Error('Export job insert returned no row');

        const stage = job.stage as 'queued' | 'running';
        if (stage !== 'queued' && stage !== 'running') {
          throw new Error(`Unreachable export stage: ${String(stage)}`);
        }

        return await ctx.exportService.enqueue(job.id);
      } catch (error: any) {
        if (error instanceof TRPCError) throw error;

        if (error instanceof HumanApprovalAlreadyResolvedError) {
          throw new TRPCError({ cause: error, code: 'CONFLICT', message: 'Already resolved.' });
        }

        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to create export: ${error.message}`,
        });
      }
    }),
});
