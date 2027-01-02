import { ENABLE_BUSINESS_FEATURES } from '@lobechat/business-const';
import { isAgentOperationInFlight, isManagedCloudDevice } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import {
  notifyDeviceStreamDecision,
  notifyDeviceStreamRequest,
} from '@/business/server/deviceStreamRequest';
import { type WorkspaceRole } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AgentModel } from '@/database/models/agent';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { DeviceStreamGrantModel } from '@/database/models/deviceStreamGrant';
import { UserModel } from '@/database/models/user';
import { router } from '@/libs/trpc/lambda';
import { signDeviceStreamToken } from '@/libs/trpc/utils/internalJwt';
import { deviceGateway } from '@/server/services/deviceGateway';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { operationIdOf } from './guards';
import { deviceProcedure } from './procedures';

/** However it is meant to end, no grant to a screen outlives this. */
export const DEVICE_STREAM_GRANT_MAX_MS = 24 * 60 * 60 * 1000;

const deviceIdInput = z.string().min(1).max(64);
const accessInput = z.enum(['view', 'control']);

const notFound = () => new TRPCError({ code: 'NOT_FOUND', message: 'Stream request not found.' });

/**
 * A colleague's own computer, shared into this workspace from their personal device list. Only such
 * a row names a person who can say yes to showing their screen, and the personal device that shows it.
 */
const streamProcedure = deviceProcedure.use(async (opts) => {
  const { ctx } = opts;
  // Remote view is a LobeHub Cloud feature: a self-hosted server offers none.
  if (!ENABLE_BUSINESS_FEATURES) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Remote view is only available on LobeHub Cloud.',
    });
  }
  if (!ctx.workspaceId) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Stream grants apply to computers shared into a workspace only.',
    });
  }
  // Someone's screen is a person's to ask for and to give: an Agent's run holds its owner's
  // rights, so it could otherwise let itself, or anyone, in.
  const purpose = (ctx as { oidcAuth?: { purpose?: unknown } }).oidcAuth?.purpose;
  if (purpose !== undefined || (await operationIdOf(ctx))) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only a person can ask for or give access to a screen.',
    });
  }
  const { deviceId } = (await opts.getRawInput()) as { deviceId: string };
  const row = await ctx.deviceModel.findWorkspaceDeviceById(deviceId);
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Workspace device not found.' });
  if (!row.sharedFromDeviceId || isManagedCloudDevice(row)) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'This is not a computer a member shared, so its screen cannot be shown.',
    });
  }
  return opts.next({
    ctx: {
      device: {
        name: row.friendlyName || row.hostname || null,
        ownerId: row.userId,
        personalDeviceId: row.sharedFromDeviceId,
        rowId: row.id,
      },
      isOwner: row.userId === ctx.userId,
      streamGrants: new DeviceStreamGrantModel(ctx.serverDB, ctx.workspaceId, {
        ownerId: row.userId,
        personalDeviceId: row.sharedFromDeviceId,
      }),
      workspaceId: ctx.workspaceId,
      workspaceRole: (ctx as { workspaceRole?: WorkspaceRole }).workspaceRole,
    },
  });
});

/** The colleague's side. The owner needs no grant: their own devices reach the computer directly. */
const viewerProcedure = streamProcedure.use(async ({ ctx, next }) => {
  if (ctx.isOwner) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'This is your own computer.' });
  }
  if (!ctx.workspaceRole || ctx.workspaceRole === 'viewer') {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Workspace viewers cannot ask for access to a screen.',
    });
  }
  return next();
});

/** The computer's owner alone: a workspace owner manages the device, not what is on its screen. */
const ownerProcedure = streamProcedure.use(async ({ ctx, next }) => {
  if (!ctx.isOwner) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only the owner of this computer can decide who sees its screen.',
    });
  }
  return next();
});

export const streamGrantsRouter = router({
  /** Allow or refuse a colleague's request, for no more than they asked. Owner of the computer only. */
  decideDeviceStream: ownerProcedure
    .input(
      z.object({
        /** Approve only; defaults to what was asked. */
        access: accessInput.optional(),
        decision: z.enum(['approve', 'reject']),
        deviceId: deviceIdInput,
        /** Approve only; at most 24 hours from now, which is also the default. */
        expiresAt: z.coerce.date().optional(),
        requestId: z.string().uuid(),
        /**
         * Approve only: `run` ends the grant with the run the request is for, and is the default
         * when there is one; `time` keeps it until `expiresAt`.
         */
        until: z.enum(['run', 'time']).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const request = await ctx.streamGrants.findById(input.requestId);
      if (!request || request.deviceId !== input.deviceId) throw notFound();

      const latest = new Date(Date.now() + DEVICE_STREAM_GRANT_MAX_MS);
      const until = input.until ?? (request.operationId ? 'run' : 'time');
      const access = input.access ?? (request.action === 'control' ? 'control' : 'view');
      if (input.decision === 'approve') {
        if (access === 'control' && request.action !== 'control') {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Control was not asked for.' });
        }
        if (until === 'run' && !request.operationId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'This request is not for a run.' });
        }
        if (
          input.expiresAt &&
          (input.expiresAt.getTime() <= Date.now() || input.expiresAt > latest)
        ) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'expiresAt must be within the next 24 hours.',
          });
        }
      }

      const row = await ctx.streamGrants.decide(
        input.decision === 'reject'
          ? { decidedBy: ctx.userId, decision: 'reject', id: request.id }
          : {
              access,
              decidedBy: ctx.userId,
              decision: 'approve',
              expiresAt: input.expiresAt ?? latest,
              followRun: until === 'run',
              id: request.id,
            },
      );
      if (!row) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'This request was already decided or withdrawn.',
        });
      }
      const { workspaceId } = ctx;
      afterUnscoped(() => notifyDeviceStreamDecision({ requestId: row.id, workspaceId }));
      return {
        access: row.action as 'control' | 'view',
        expiresAt: row.expiresAt,
        id: row.id,
        status: row.status,
        until,
      };
    }),

  /** What the caller may do with a colleague's screen now, and their request that waits. */
  getDeviceStreamAccess: viewerProcedure
    .input(z.object({ deviceId: deviceIdInput }))
    .query(async ({ ctx, input }) => {
      const [control, view, pending] = await Promise.all([
        ctx.streamGrants.findActive(input.deviceId, ctx.userId, 'control'),
        ctx.streamGrants.findActive(input.deviceId, ctx.userId, 'view'),
        ctx.streamGrants.findPending(input.deviceId, ctx.userId),
      ]);
      const grant = control ?? view;
      return {
        grant: grant
          ? {
              access: control ? ('control' as const) : ('view' as const),
              expiresAt: grant.expiresAt,
              id: grant.id,
              until: grant.scope === 'operation' ? ('run' as const) : ('time' as const),
            }
          : null,
        request: pending
          ? {
              access: pending.action as 'control' | 'view',
              createdAt: pending.createdAt,
              id: pending.id,
            }
          : null,
      };
    }),

  /** Who may see this computer's screen now, and who is asking. Owner of the computer only. */
  listDeviceStreamGrants: ownerProcedure
    .input(z.object({ deviceId: deviceIdInput }))
    .query(({ ctx, input }) => ctx.streamGrants.listOpen(input.deviceId)),

  /**
   * The ticket the device gateway lets the caller in with. It lives five minutes and is minted
   * again to go on: each time everything is checked anew, so a run that ended, a computer that is
   * no longer shared or a member who left stops the picture within that time.
   */
  mintDeviceStreamToken: viewerProcedure
    .input(z.object({ access: accessInput, deviceId: deviceIdInput }))
    .mutation(async ({ ctx, input }) => {
      const grant = await ctx.streamGrants.findActive(input.deviceId, ctx.userId, input.access);
      if (!grant?.expiresAt) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'The owner of this computer has not allowed this, or it has ended.',
        });
      }
      const [viewer] = await UserModel.findByIds(ctx.serverDB, [ctx.userId]);
      const { expiresAt, token } = await signDeviceStreamToken({
        access: input.access,
        deviceId: ctx.device.personalDeviceId,
        grantExpiresAt: grant.expiresAt,
        grantId: grant.id,
        ownerId: ctx.device.ownerId,
        userId: ctx.userId,
        viewerName: viewer?.fullName || viewer?.username || undefined,
      });
      await ctx.streamGrants.touch(grant.id);
      return {
        access: input.access,
        /** The device to open at the gateway; not the workspace's id for it. */
        deviceId: ctx.device.personalDeviceId,
        expiresAt,
        grantExpiresAt: grant.expiresAt,
        grantId: grant.id,
        /** Whose connections at the gateway to join: `/ws?userId=`. */
        ownerId: ctx.device.ownerId,
        token,
      };
    }),

  /** Ask a colleague to let the caller watch, or control, their computer. */
  requestDeviceStream: viewerProcedure
    .input(
      z.object({
        access: accessInput.default('view'),
        /**
         * The Agent the caller asks through, when it is not for a run: the owner is told in their
         * own conversation with it.
         */
        agentId: z.string().min(1).optional(),
        deviceId: deviceIdInput,
        /** The caller's own run the request is for; the grant can then end with it. */
        operationId: z.string().min(1).optional(),
        /** Shown to the owner. */
        reason: z.string().max(2000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const active = await ctx.streamGrants.findActive(input.deviceId, ctx.userId, input.access);
      if (active) return { requestId: active.id, status: 'approved' as const };

      let { agentId } = input;
      if (
        agentId &&
        !(await new AgentModel(ctx.serverDB, ctx.userId, ctx.workspaceId).existsById(agentId))
      ) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'That Agent is not in this workspace.',
        });
      }
      if (input.operationId) {
        const operation = await new AgentOperationModel(
          ctx.serverDB,
          ctx.userId,
          ctx.workspaceId,
        ).findOwnOperationById(input.operationId);
        if (
          !operation ||
          operation.userId !== ctx.userId ||
          operation.workspaceId !== ctx.workspaceId ||
          !isAgentOperationInFlight(operation.status)
        ) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'That run is not going on.' });
        }
        agentId = operation.agentId ?? agentId;
      }

      const { created, request } = await ctx.streamGrants.request({
        access: input.access,
        deviceId: input.deviceId,
        deviceUuid: ctx.device.rowId,
        granteeId: ctx.userId,
        operationId: input.operationId,
        reason: input.reason,
      });
      if (created) {
        const { device, userId, workspaceId } = ctx;
        afterUnscoped(() =>
          notifyDeviceStreamRequest({
            access: input.access,
            agentId,
            deviceId: input.deviceId,
            deviceName: device.name,
            operationId: input.operationId,
            ownerUserId: device.ownerId,
            reason: request.note,
            requesterUserId: userId,
            requestId: request.id,
            workspaceId,
          }),
        );
      }
      return { requestId: request.id, status: 'pending' as const };
    }),

  /**
   * Take a grant back, or withdraw a request: the one whose screen it is for anyone, a colleague for
   * their own. A running picture is cut at once.
   */
  revokeDeviceStream: streamProcedure
    .input(z.object({ deviceId: deviceIdInput, grantId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const grant = await ctx.streamGrants.findById(input.grantId);
      if (!grant || grant.deviceId !== input.deviceId) throw notFound();
      // The owner the grant is about: the computer's row may have passed to someone else since.
      const ownerId = grant.requestContext?.screen?.ownerId;
      if (!ownerId || (ctx.userId !== ownerId && ctx.userId !== grant.granteeId)) throw notFound();

      const revoked = await ctx.streamGrants.revoke({
        deviceId: input.deviceId,
        id: grant.id,
        revokedBy: ctx.userId,
      });
      // As it was closed, not as read above: it may have been approved, and opened, in between.
      const closed = revoked ?? (await ctx.streamGrants.findById(grant.id));
      // Also when it was already closed: that is how a cut the gateway missed is tried again.
      const disconnected =
        closed?.status !== 'approved' || (await deviceGateway.revokeStreamGrant(ownerId, grant.id));
      if (revoked) {
        const { workspaceId } = ctx;
        afterUnscoped(() => notifyDeviceStreamDecision({ requestId: grant.id, workspaceId }));
      }
      return {
        /** False when the gateway could not be told: the picture then ends within five minutes. */
        disconnected,
        revoked: !!revoked,
      };
    }),
});
