import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import {
  notifyDeviceExecDecision,
  notifyDeviceExecRequest,
} from '@/business/server/deviceExecRequest';
import { type WorkspaceRole } from '@/business/server/trpc-middlewares/workspaceAuth';
import { DeviceExecGrantModel } from '@/database/models/deviceExecGrant';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import { users } from '@/database/schemas';
import { router } from '@/libs/trpc/lambda';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { canEditWorkspaceDevice } from '../deviceWorkspaceGuard';
import { assertDeviceOperable } from './guards';
import { deviceProcedure } from './procedures';

/** The agent run behind the call, when its own token made it. */
const operationIdOf = (ctx: unknown): string | undefined => {
  const claim = (ctx as { oidcAuth?: { operation_id?: unknown } }).oidcAuth?.operation_id;
  return typeof claim === 'string' && claim ? claim : undefined;
};

/** What a request looks like to the member who made it. */
const requestStatusOf = (row: {
  expiresAt: Date | null;
  revokedAt: Date | null;
  status: 'approved' | 'pending' | 'rejected';
}): 'approved' | 'expired' | 'pending' | 'rejected' | 'withdrawn' => {
  if (row.status === 'rejected') return 'rejected';
  if (row.revokedAt) return 'withdrawn';
  if (row.status === 'pending') return 'pending';
  return row.expiresAt && row.expiresAt.getTime() <= Date.now() ? 'expired' : 'approved';
};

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
   * Open exec grants (active ones and requests waiting for a decision) on every workspace device the caller manages (the ones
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

  /**
   * Ask the device's managers for permission to run commands on it, after
   * `mintDeviceExecToken` refused for want of a grant. Resolves `approved` when
   * the caller needs none (or already holds one); otherwise opens (or reuses)
   * the caller's pending request and tells the enroller, once per request.
   * The caller then polls `getDeviceExecRequest` and mints again once approved.
   */
  requestDeviceExec: deviceProcedure
    .input(
      z.object({
        /** The command the caller wants to run, shown to whoever decides. */
        command: z.string().max(4000).optional(),
        deviceId: deviceIdInput,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.workspaceId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Exec requests apply to workspace devices only.',
        });
      }
      const workspaceRole = (ctx as { workspaceRole?: WorkspaceRole }).workspaceRole;
      await assertDeviceOperable({ ...ctx, workspaceRole }, input.deviceId, 'run a command');
      const row = await ctx.deviceModel.findWorkspaceDeviceById(input.deviceId);
      if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Workspace device not found.' });

      const model = new DeviceExecGrantModel(ctx.serverDB, ctx.workspaceId);
      if (
        canEditWorkspaceDevice(workspaceRole, ctx.userId, row.userId, row) ||
        (await model.findActive(input.deviceId, ctx.userId))
      ) {
        return { status: 'approved' as const };
      }

      const operationId = operationIdOf(ctx);
      const { created, request } = await model.request({
        command: input.command,
        context: operationId ? { operationId } : null,
        deviceId: input.deviceId,
        granteeId: ctx.userId,
      });

      const [enroller] = await ctx.serverDB
        .select({ fullName: users.fullName, id: users.id, username: users.username })
        .from(users)
        .where(eq(users.id, row.userId))
        .limit(1);

      if (created) {
        const workspaceId = ctx.workspaceId;
        afterUnscoped(() =>
          notifyDeviceExecRequest({
            command: request.requestedCommand,
            deviceId: input.deviceId,
            deviceName: row.friendlyName || row.hostname || null,
            enrollerUserId: row.userId,
            operationId,
            requestId: request.id,
            requesterUserId: ctx.userId,
            workspaceId,
          }),
        );
      }

      return {
        approver: enroller
          ? { id: enroller.id, name: enroller.fullName || enroller.username || null }
          : null,
        requestId: request.id,
        status: 'pending' as const,
      };
    }),

  /** Where the caller's own request stands, for `lh device exec` waiting on it. */
  getDeviceExecRequest: deviceProcedure
    .input(z.object({ deviceId: deviceIdInput, requestId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      if (!ctx.workspaceId) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Exec request not found.' });
      }
      const row = await new DeviceExecGrantModel(ctx.serverDB, ctx.workspaceId).findById(
        input.requestId,
      );
      if (!row || row.granteeId !== ctx.userId || row.deviceId !== input.deviceId) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Exec request not found.' });
      }
      return { expiresAt: row.expiresAt, status: requestStatusOf(row) };
    }),

  /** Approve or reject a member's pending request to run commands on the device. */
  decideDeviceExec: execGrantProcedure
    .input(
      z.object({
        decision: z.enum(['approve', 'reject']),
        deviceId: deviceIdInput,
        /** Approve only; absent = until revoked. */
        expiresAt: z.coerce.date().optional(),
        note: z.string().max(500).optional(),
        requestId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.expiresAt && input.expiresAt.getTime() <= Date.now()) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'expiresAt must be in the future.' });
      }
      const existing = await ctx.execGrants.findById(input.requestId);
      if (!existing || existing.deviceId !== input.deviceId) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Exec request not found.' });
      }
      const row = await ctx.execGrants.decide({
        decidedBy: ctx.userId,
        decision: input.decision,
        expiresAt: input.expiresAt,
        id: input.requestId,
        note: input.note,
      });
      if (!row) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'This request was already decided or withdrawn.',
        });
      }
      const workspaceId = ctx.workspaceId!;
      afterUnscoped(() => notifyDeviceExecDecision({ requestId: row.id, workspaceId }));
      return { expiresAt: row.expiresAt, id: row.id, status: row.status };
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
      const rows = await ctx.execGrants.listOpen(input.deviceId);
      return rows.map((r) => ({
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
        grantedBy: r.grantedBy,
        granteeId: r.granteeId,
        id: r.id,
        lastUsedAt: r.lastUsedAt,
        note: r.note,
        requestedCommand: r.requestedCommand,
        status: r.status,
      }));
    }),

  revokeDeviceExec: execGrantProcedure
    .input(z.object({ deviceId: deviceIdInput, granteeId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const closed = await ctx.execGrants.revokeOpen({
        deviceId: input.deviceId,
        granteeId: input.granteeId,
        revokedBy: ctx.userId,
      });
      const workspaceId = ctx.workspaceId!;
      for (const requestId of closed) {
        afterUnscoped(() => notifyDeviceExecDecision({ requestId, workspaceId }));
      }
      return { revoked: closed.length > 0 };
    }),
});
