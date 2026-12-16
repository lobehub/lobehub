import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { type WorkspaceRole } from '@/business/server/trpc-middlewares/workspaceAuth';
import { DeviceExecGrantModel } from '@/database/models/deviceExecGrant';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import { router } from '@/libs/trpc/lambda';

import { canEditWorkspaceDevice } from '../deviceWorkspaceGuard';
import { deviceProcedure } from './procedures';

/** Managing grants is the same right as editing the device's registration. */
const execGrantProcedure = deviceProcedure.use(async (opts) => {
  const { ctx } = opts;
  if (!ctx.workspaceId) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Exec grants apply to workspace devices only.',
    });
  }
  const raw = (await opts.getRawInput()) as { deviceId: string };
  const row = await ctx.deviceModel.findWorkspaceDeviceById(raw.deviceId);
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Workspace device not found.' });
  const workspaceRole = (ctx as { workspaceRole?: WorkspaceRole }).workspaceRole;
  if (!canEditWorkspaceDevice(workspaceRole, ctx.userId, row.userId, row)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only the enrolling member or a workspace owner can manage exec grants.',
    });
  }
  return opts.next({
    ctx: { execGrants: new DeviceExecGrantModel(ctx.serverDB, ctx.workspaceId) },
  });
});

const deviceIdInput = z.string().min(1).max(64);

export const execGrantsRouter = router({
  /**
   * Active exec grants on every workspace device the caller manages (the ones
   * they enrolled; all of them for an owner; public ones for an admin), with
   * device and member names, for a settings list that spans devices.
   */
  listManagedDeviceExecGrants: deviceProcedure.query(async ({ ctx }) => {
    if (!ctx.workspaceId) return [];
    const workspaceRole = (ctx as { workspaceRole?: WorkspaceRole }).workspaceRole;
    const rows = await new DeviceExecGrantModel(
      ctx.serverDB,
      ctx.workspaceId,
    ).listActiveWithContext();
    return rows.filter((row) =>
      canEditWorkspaceDevice(workspaceRole, ctx.userId, row.device.enrollerUserId, row.device),
    );
  }),

  /** Allow a workspace member to run commands on a device, optionally until `expiresAt`. */
  grantDeviceExec: execGrantProcedure
    .input(
      z.object({
        deviceId: deviceIdInput,
        expiresAt: z.coerce.date().optional(),
        granteeId: z.string().min(1),
        /** Why the member needs exec, kept with the grant for later review. */
        note: z.string().max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.expiresAt && input.expiresAt.getTime() <= Date.now()) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'expiresAt must be in the future.' });
      }
      const member = await new WorkspaceMemberModel(ctx.serverDB, ctx.userId).getMember(
        ctx.workspaceId!,
        input.granteeId,
      );
      if (!member) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'That user is not a workspace member.' });
      }
      if (member.role === 'viewer') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Viewers cannot be granted exec.' });
      }
      const grant = await ctx.execGrants.grant({
        deviceId: input.deviceId,
        expiresAt: input.expiresAt,
        grantedBy: ctx.userId,
        granteeId: input.granteeId,
        note: input.note,
      });
      return { expiresAt: grant.expiresAt, id: grant.id, note: grant.note };
    }),

  listDeviceExecGrants: execGrantProcedure
    .input(z.object({ deviceId: deviceIdInput }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.execGrants.listActive(input.deviceId);
      return rows.map((r) => ({
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
        grantedBy: r.grantedBy,
        granteeId: r.granteeId,
        id: r.id,
        lastUsedAt: r.lastUsedAt,
        note: r.note,
      }));
    }),

  revokeDeviceExec: execGrantProcedure
    .input(z.object({ deviceId: deviceIdInput, granteeId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => ({
      revoked: await ctx.execGrants.revoke({
        deviceId: input.deviceId,
        granteeId: input.granteeId,
        revokedBy: ctx.userId,
      }),
    })),
});
