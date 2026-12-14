import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import type { WorkspaceRole } from '@/business/server/trpc-middlewares/workspaceAuth';
import {
  DeviceExecGrantModel,
  EXEC_GRANT_MAX_TTL_MS,
} from '@/database/models/deviceExecGrant';
import { WorkspaceAuditLogModel } from '@/database/models/workspaceAuditLog';
import { router } from '@/libs/trpc/lambda';

import { deviceProcedure } from './procedures';

/** Approving or revoking exec is a workspace owner/admin decision. */
const assertGrantApprover = (ctx: { workspaceId?: string }) => {
  const role = (ctx as { workspaceRole?: WorkspaceRole }).workspaceRole;
  if (!ctx.workspaceId) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Exec grants exist only in a workspace.' });
  }
  if (role !== 'owner' && role !== 'admin') {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only a workspace owner or admin can manage device exec grants.',
    });
  }
};

export const execGrantsRouter = router({
  /** `deviceId` input also passes the device visibility gate in `deviceProcedure`. */
  createExecGrant: deviceProcedure
    .input(
      z.object({
        deviceId: z.string().min(1).max(64),
        subjectId: z.string().min(1).max(128),
        subjectType: z.enum(['user', 'agent']),
        ttlSeconds: z
          .number()
          .int()
          .positive()
          .max(EXEC_GRANT_MAX_TTL_MS / 1000)
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertGrantApprover(ctx);
      const c = ctx as typeof ctx & { serverDB: any };
      const grant = await new DeviceExecGrantModel(c.serverDB, ctx.workspaceId!).create({
        deviceId: input.deviceId,
        grantedBy: ctx.userId,
        subjectId: input.subjectId,
        subjectType: input.subjectType,
        ttlMs: input.ttlSeconds ? input.ttlSeconds * 1000 : undefined,
      });
      if (!grant) throw new TRPCError({ code: 'NOT_FOUND', message: 'Device not found.' });

      await new WorkspaceAuditLogModel(c.serverDB).create({
        action: 'device.exec_grant_created',
        metadata: {
          deviceId: input.deviceId,
          expiresAt: grant.expiresAt,
          subjectId: input.subjectId,
          subjectType: input.subjectType,
        },
        resourceId: grant.id,
        resourceType: 'device_exec_grant',
        userId: ctx.userId,
        workspaceId: ctx.workspaceId!,
      });
      return grant;
    }),

  listExecGrants: deviceProcedure
    .input(z.object({ includeInactive: z.boolean().optional() }).optional())
    .query(async ({ ctx, input }) => {
      assertGrantApprover(ctx);
      const c = ctx as typeof ctx & { serverDB: any };
      return new DeviceExecGrantModel(c.serverDB, ctx.workspaceId!).list(input ?? {});
    }),

  revokeExecGrant: deviceProcedure
    .input(z.object({ id: z.string().uuid(), reason: z.string().max(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      assertGrantApprover(ctx);
      const c = ctx as typeof ctx & { serverDB: any };
      const row = await new DeviceExecGrantModel(c.serverDB, ctx.workspaceId!).revoke(
        input.id,
        ctx.userId,
        input.reason,
      );
      if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'No active grant with that id.' });

      await new WorkspaceAuditLogModel(c.serverDB).create({
        action: 'device.exec_grant_revoked',
        metadata: { reason: input.reason, subjectId: row.subjectId, subjectType: row.subjectType },
        resourceId: row.id,
        resourceType: 'device_exec_grant',
        userId: ctx.userId,
        workspaceId: ctx.workspaceId!,
      });
      return { success: true };
    }),
});
