import { SlidesToolError } from '@lobechat/builtin-tool-slides/executionRuntime';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import {
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { SlidesService } from '@/server/services/slides';

const TRPC_CODES = {
  conflict: 'CONFLICT',
  forbidden: 'FORBIDDEN',
  invalid_input: 'BAD_REQUEST',
  not_found: 'NOT_FOUND',
  stale: 'CONFLICT',
  unavailable: 'PRECONDITION_FAILED',
} as const;

const slidesProcedure = wsCompatProcedure.use(serverDatabase).use(async ({ ctx, next }) =>
  next({
    ctx: {
      slides: new SlidesService(ctx.serverDB, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      }),
    },
  }),
);

const writeProcedure = slidesProcedure.use(requireWorkspaceRoleWhenScoped('member'));

const guarded = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SlidesToolError) {
      throw new TRPCError({ cause: error, code: TRPC_CODES[error.code], message: error.message });
    }
    throw error;
  }
};

const fileId = z.string().min(1).max(128);

export const slidesRouter = router({
  get: slidesProcedure
    .input(z.object({ fileId }))
    .query(({ ctx, input }) => guarded(() => ctx.slides.getDeck(input.fileId))),

  getProposalImages: slidesProcedure
    .input(z.object({ fileId, proposalId: z.string().max(128) }))
    .query(({ ctx, input }) =>
      guarded(() => ctx.slides.getProposalImages(input.fileId, input.proposalId)),
    ),

  listVersions: slidesProcedure
    .input(z.object({ fileId }))
    .query(({ ctx, input }) => guarded(() => ctx.slides.listVersions(input.fileId))),

  rejectProposals: writeProcedure
    .input(z.object({ fileId, ids: z.array(z.string().max(128)).min(1).max(50) }))
    .mutation(({ ctx, input }) =>
      guarded(() => ctx.slides.rejectProposals(input.fileId, input.ids)),
    ),

  restoreVersion: writeProcedure
    .input(z.object({ expectedFileId: fileId, version: z.number().int().positive() }))
    .mutation(({ ctx, input }) => guarded(() => ctx.slides.restoreVersion(input))),

  save: writeProcedure
    .input(
      z.object({
        decision: z
          .object({
            accepted: z.array(z.string().max(128)).max(50).optional(),
            rejected: z.array(z.string().max(128)).max(50).optional(),
          })
          .optional(),
        expectedFileId: fileId,
        fileId,
        sessionId: z.string().min(8).max(64).optional(),
      }),
    )
    .mutation(({ ctx, input }) => guarded(() => ctx.slides.saveUpload(input))),
});
