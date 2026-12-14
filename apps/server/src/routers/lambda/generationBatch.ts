import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { serverDBEnv } from '@/config/db';
import { GenerationBatchModel } from '@/database/models/generationBatch';
import { GenerationDeletionRepo } from '@/database/repositories/generationDeletion';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { FileService } from '@/server/services/file';
import { getVideoAvgLatencies, getVideoLatencyKey } from '@/server/services/generation/latency';

import { assertWorkspaceRowManageable } from './_helpers/assertWorkspaceRowManageable';

const generationBatchProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      fileService: new FileService(ctx.serverDB, ctx.userId, wsId),
      generationBatchModel: new GenerationBatchModel(ctx.serverDB, ctx.userId, wsId),
      generationDeletionRepo: new GenerationDeletionRepo(ctx.serverDB, ctx.userId, wsId),
    },
  });
});

export const generationBatchRouter = router({
  deleteGenerationBatch: generationBatchProcedure
    .use(withScopedPermission('file:delete'))
    .input(z.object({ batchId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const batch = await ctx.generationBatchModel.findById(input.batchId);
      // Missing row → keep the delete idempotent, nothing to authorize.
      if (!batch) return;
      assertWorkspaceRowManageable(ctx, batch.userId, 'generation batch');

      // 1. Delete database records (including the generated files) and get the storage keys to clean
      const result = await ctx.generationDeletionRepo.deleteBatch(
        input.batchId,
        serverDBEnv.REMOVE_GLOBAL_FILE,
      );

      // If batch not found, return early
      if (!result) {
        return;
      }

      const { deletedBatch, filesToDelete } = result;

      // 2. Clean up asset files from S3 (videos, covers, thumbnails)
      // Note: Even if file deletion fails, we consider the batch deletion successful
      // since the database record has been removed and users won't see the batch anymore
      if (filesToDelete.length > 0) {
        try {
          await ctx.fileService.deleteFiles(filesToDelete);
        } catch (error) {
          // Log the error but don't throw - file cleanup failure shouldn't affect
          // the user experience since the database operation succeeded
          console.error('Failed to delete files from S3:', error);
        }
      }

      return deletedBatch;
    }),

  /** Newest batches across every topic of the current space, one page at a time. */
  listRecentBatches: generationBatchProcedure
    .input(
      z.object({
        cursor: z.object({ createdAt: z.coerce.date(), id: z.string() }).optional(),
        limit: z.number().int().min(1).max(100).default(30),
        type: z.enum(['image', 'music', 'video']).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      return ctx.generationBatchModel.queryRecentWithGenerations(input);
    }),

  /** Real number of results in the current space per type, independent of how many pages a client loaded. */
  countGenerations: generationBatchProcedure.query(async ({ ctx }) => {
    return ctx.generationBatchModel.countGenerationsByType();
  }),

  getGenerationBatches: generationBatchProcedure
    .input(z.object({ topicId: z.string(), type: z.enum(['image', 'music', 'video']).optional() }))
    .query(async ({ ctx, input }) => {
      const batches = await ctx.generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
        input.topicId,
      );

      if (input.type !== 'video') return batches;

      const latencies = await getVideoAvgLatencies(
        batches.map((batch) => ({ model: batch.model, provider: batch.provider })),
      );

      return batches.map((batch) => ({
        ...batch,
        avgLatencyMs: latencies.get(getVideoLatencyKey(batch)) ?? null,
      }));
    }),
});

export type GenerationBatchRouter = typeof generationBatchRouter;
