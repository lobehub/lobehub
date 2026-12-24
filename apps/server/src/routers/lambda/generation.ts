import { trace } from '@lobechat/observability-otel/api';
import type { SpendOrigin } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AsyncTaskModel } from '@/database/models/asyncTask';
import { GenerationModel } from '@/database/models/generation';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { FileService } from '@/server/services/file';
import { type AsyncTaskError } from '@/types/asyncTask';
import { AsyncTaskStatus, AsyncTaskType } from '@/types/asyncTask';
import { type Generation, type ImageGenerationLayer } from '@/types/generation';

import { assertWorkspaceRowManageable } from './_helpers/assertWorkspaceRowManageable';

const generationProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      asyncTaskModel: new AsyncTaskModel(ctx.serverDB, ctx.userId, wsId),
      fileService: new FileService(ctx.serverDB, ctx.userId, wsId),
      generationModel: new GenerationModel(ctx.serverDB, ctx.userId, wsId),
    },
  });
});

export type GetGenerationStatusResult = {
  error: AsyncTaskError | null;
  generation: Generation | null;
  /** Original requested model identifier persisted on the async task (e.g. virtual routed model). */
  requestedModelId?: string;
  status: AsyncTaskStatus;
};

export const generationRouter = router({
  deleteGeneration: generationProcedure
    .use(withScopedPermission('file:delete'))
    .input(z.object({ generationId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const generation = await ctx.generationModel.findById(input.generationId);
      // Missing row → keep the delete idempotent, nothing to authorize.
      if (!generation) return;
      assertWorkspaceRowManageable(ctx, generation.userId, 'generation');

      // Delete the generation record from database and get the deleted data
      const deletedGeneration = await ctx.generationModel.delete(input.generationId);

      if (!deletedGeneration) return;

      // Note: Based on new requirements, don't delete main file (fileId), only delete thumbnail
      // If generation has a thumbnail, delete it from S3
      if (deletedGeneration.asset) {
        const asset = deletedGeneration.asset as any;

        // Only delete thumbnail URL if exists
        if (asset.thumbnailUrl) {
          await ctx.fileService.deleteFile(asset.thumbnailUrl);
        }

        // Each layer image is a file of its own and stays in the library like the main file;
        // only the layer thumbnails belong to the generation
        const layerKeys = ((asset.layers ?? []) as ImageGenerationLayer[]).flatMap((layer) =>
          layer.thumbnailUrl ? [layer.thumbnailUrl] : [],
        );
        if (layerKeys.length > 0) {
          await ctx.fileService.deleteFiles(layerKeys);
        }
      }

      return deletedGeneration;
    }),

  getGenerationStatus: generationProcedure
    .input(z.object({ asyncTaskId: z.string(), generationId: z.string() }))
    .query(async ({ ctx, input }) => {
      const visitor = ctx.spendOrigin?.visitorShare;
      // The visitor tool accepts model-supplied IDs. Never mutate a task via this lookup;
      // the async worker owns cancellation and billing, including its timeout.
      if (!visitor) await ctx.asyncTaskModel.checkTimeoutTasks([input.asyncTaskId]);

      const asyncTask = await ctx.asyncTaskModel.findById(input.asyncTaskId);
      if (!asyncTask) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Async task not found' });
      }
      if (visitor) {
        const scope = ctx.generationShareScope;
        const metadata = asyncTask.metadata as {
          shareTopicId?: string;
          spendOrigin?: SpendOrigin;
        } | null;
        const stored = metadata?.spendOrigin?.visitorShare;
        const type =
          scope?.type === 'image' ? AsyncTaskType.ImageGeneration : AsyncTaskType.VideoGeneration;
        if (
          !scope?.topicId ||
          metadata?.shareTopicId !== scope.topicId ||
          asyncTask.type !== type ||
          visitor.visitorUserId !== ctx.userId ||
          visitor.workspaceId !== (ctx.workspaceId ?? null) ||
          asyncTask.userId !== ctx.userId ||
          asyncTask.workspaceId !== visitor.workspaceId ||
          stored?.shareId !== visitor.shareId ||
          stored.agentId !== visitor.agentId ||
          stored.visitorUserId !== visitor.visitorUserId ||
          stored.workspaceId !== visitor.workspaceId
        )
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Async task not found' });

        const generation = await ctx.generationModel.findByAsyncTaskId(input.asyncTaskId);
        if (
          generation?.id !== input.generationId ||
          generation.userId !== ctx.userId ||
          generation.workspaceId !== visitor.workspaceId
        )
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Generation not found' });
      }

      /**
       * Image and video clients (including the chat video tool, every 3s) poll this shared
       * endpoint, so tag the request span with the task type to split polling volume by kind.
       */
      trace.getActiveSpan()?.setAttributes({
        'generation.task.status': asyncTask.status ?? undefined,
        'generation.task.type': asyncTask.type ?? undefined,
      });

      const { status, error, metadata } = asyncTask;
      const persistedRequestedModelId =
        metadata &&
        typeof metadata === 'object' &&
        'requestedModelId' in metadata &&
        typeof (metadata as { requestedModelId?: unknown }).requestedModelId === 'string'
          ? (metadata as { requestedModelId: string }).requestedModelId.trim() || undefined
          : undefined;
      const result: GetGenerationStatusResult = {
        error: null,
        generation: null,
        ...(persistedRequestedModelId && { requestedModelId: persistedRequestedModelId }),
        status: status as AsyncTaskStatus,
      };

      if (asyncTask.status === AsyncTaskStatus.Success) {
        const generation = await ctx.generationModel.findByIdAndTransform(input.generationId);
        if (!generation) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Generation not found' });
        }

        result.generation = generation;
      } else if (asyncTask.status === AsyncTaskStatus.Error) {
        result.error = error as AsyncTaskError;
      }

      return result;
    }),
});

export type GenerationRouter = typeof generationRouter;
