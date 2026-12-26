import { z } from 'zod';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { LiveSurfaceService } from '@/server/services/liveSurface';

const sandboxInputSchema = z.object({
  allowedNetworkDomains: z.array(z.string()).default([]),
  command: z.array(z.string().min(1)).min(1),
  credentialKeys: z.array(z.string()).default([]),
  deviceId: z.string().min(1).optional(),
  entryFile: z.string().min(1),
  files: z.record(z.string(), z.string()),
  runtime: z.enum(['cloud_sandbox', 'device_sandbox']),
  timeoutMs: z.number().int().min(1000).max(120_000).optional(),
});

const liveSurfaceProcedure = wsCompatProcedure.use(serverDatabase).use(({ ctx, next }) =>
  next({
    ctx: {
      liveSurfaceService: new LiveSurfaceService(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      ),
    },
  }),
);

export const liveSurfaceRouter = router({
  create: liveSurfaceProcedure
    .input(
      z.object({
        id: z.string().min(1).optional(),
        operations: z.array(z.record(z.string(), z.unknown())).min(1),
        outputSchema: z.record(z.string(), z.unknown()),
        presentation: z.enum(['full', 'inline']).optional(),
        sandbox: sandboxInputSchema,
        title: z.string().min(1).max(200),
        workId: z.string().min(1).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.liveSurfaceService.create(input)),

  delete: liveSurfaceProcedure
    .input(z.object({ surfaceId: z.string().min(1) }))
    .mutation(({ ctx, input }) => ctx.liveSurfaceService.delete(input.surfaceId)),

  get: liveSurfaceProcedure
    .input(z.object({ surfaceId: z.string().min(1) }))
    .query(({ ctx, input }) => ctx.liveSurfaceService.get(input.surfaceId)),

  list: liveSurfaceProcedure.query(({ ctx }) => ctx.liveSurfaceService.list()),

  listRuns: liveSurfaceProcedure
    .input(
      z.object({
        limit: z.number().int().min(1).max(200).optional(),
        surfaceId: z.string().min(1),
      }),
    )
    .query(({ ctx, input }) => ctx.liveSurfaceService.listRuns(input.surfaceId, input.limit)),

  refresh: liveSurfaceProcedure
    .input(
      z.object({
        surfaceId: z.string().min(1),
        trigger: z.enum(['manual', 'repair']).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.liveSurfaceService.refresh(input)),

  repairScript: liveSurfaceProcedure
    .input(
      z.object({
        sandbox: sandboxInputSchema,
        surfaceId: z.string().min(1),
      }),
    )
    .mutation(({ ctx, input }) => ctx.liveSurfaceService.repairScript(input)),

  resolveRunData: liveSurfaceProcedure
    .input(
      z.object({
        runId: z.string().min(1),
        surfaceId: z.string().min(1),
      }),
    )
    .query(({ ctx, input }) =>
      ctx.liveSurfaceService.resolveRunData(input.surfaceId, input.runId),
    ),
});
