import { Code, ConnectError } from '@connectrpc/connect';
import { isGoOperation } from '@lobechat/const/operationId';
import { turnBrowserTimingSchema } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { DeviceExecGrantModel } from '@/database/models/deviceExecGrant';
import { router } from '@/libs/trpc/lambda';
import { requireGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import {
  issueCanonicalDeviceTicket,
  issueDeviceTicket,
} from '@/server/modules/GoAgentRuntime/tickets';
import { aiAgentBaseProcedure } from '@/server/routers/lambda/aiAgent/procedures';
import {
  assertDeviceExecAllowed,
  assertDeviceOperable,
} from '@/server/routers/lambda/device/guards';
import { deviceProcedure } from '@/server/routers/lambda/device/procedures';
import { DeviceAccessResolver } from '@/server/services/deviceAccess';

import { recordBrowserTiming } from './browserTiming';
import { revoked } from './scope';
import { workspaceDeviceGrant } from './workspaceDevice';

const id = z.string().min(1).max(512);
// Preserve the RPC contract when the executor reports a stale revision.
// Keep private Connect details (receipts, tool arguments) on the host.
const base = aiAgentBaseProcedure.use(async ({ next }) => {
  const result = await next();
  if (result.ok || !(result.error.cause instanceof ConnectError)) return result;
  const { code } = result.error.cause;
  if ([Code.AlreadyExists, Code.FailedPrecondition, Code.Aborted].includes(code))
    throw new TRPCError({ code: 'CONFLICT' });
  if (code === Code.PermissionDenied) throw new TRPCError({ code: 'FORBIDDEN' });
  if (code === Code.NotFound) throw new TRPCError({ code: 'NOT_FOUND' });
  if (code === Code.InvalidArgument) throw new TRPCError({ code: 'BAD_REQUEST' });
  throw new TRPCError({ code: 'SERVICE_UNAVAILABLE' });
});
const write = base.use(withScopedPermission('message:create'));
const deviceId = z.string().min(1).max(128);
export const ticket = z.discriminatedUnion('kind', [
  z.object({
    deviceId,
    kind: z.literal('device'),
    mode: z.enum(['legacy', 'canonical']).optional(),
  }),
  z.object({
    kind: z.literal('terminal'),
    deviceId,
    terminalId: id,
    access: z.enum(['read', 'write']),
  }),
]);

/** Private adapters for the device process and pagehide keepalive only. */
export const goAgentRuntimeHttpApi = router({
  browserTiming: write
    .input(
      z.object({
        operationId: z.string().max(256).refine(isGoOperation),
        timing: turnBrowserTimingSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const recorded = await recordBrowserTiming(
        ctx.serverDB,
        requireGoAgentRuntimeDeployment().AGENT_RUNTIME_DEPLOYMENT_ID,
        ctx,
        input.operationId,
        input.timing,
      );
      return recorded ? input.timing : null;
    }),
  ticket: deviceProcedure.input(ticket).mutation(async ({ ctx, input }) => {
    const config = requireGoAgentRuntimeDeployment();
    if (!config.AGENT_RUNTIME_DEVICE_GATEWAY_URL || !config.AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN)
      throw new TRPCError({ code: 'PRECONDITION_FAILED' });

    if (input.kind === 'device' && input.mode === 'canonical') {
      const resolver = new DeviceAccessResolver();
      const decision = await resolver.resolveCallableDevice({
        action: 'manage',
        db: ctx.serverDB,
        rawDeviceId: input.deviceId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        workspaceRole: ctx.workspaceRole,
      });
      if (!decision.allowed) {
        if (decision.code === 'NOT_FOUND') throw new TRPCError({ code: 'NOT_FOUND' });
        revoked();
      }
      const issued = await issueCanonicalDeviceTicket({
        deviceId: decision.routingTargets.canonicalDeviceId,
        ownerId: decision.owner.ownerId,
        ownerType: decision.owner.ownerType,
        subject: ctx.userId,
      });
      return {
        ...issued,
        deviceId: decision.routingTargets.canonicalDeviceId,
        gatewayUrl: config.AGENT_RUNTIME_DEVICE_GATEWAY_URL,
        mode: 'canonical' as const,
      };
    }

    const device = ctx.workspaceId
      ? await ctx.deviceModel.findWorkspaceDeviceById(input.deviceId)
      : await ctx.deviceModel.findPersonalByDeviceId(input.deviceId);
    if (!device) throw new TRPCError({ code: 'NOT_FOUND' });
    if (input.kind === 'device' && device.userId !== ctx.userId) revoked();
    await assertDeviceOperable(ctx, input.deviceId, 'connect a device');
    let deviceGrantRevision: string | undefined;
    if (input.kind === 'terminal') {
      const isOwn = device.userId === ctx.userId;
      if (!isOwn && !config.AGENT_RUNTIME_DEVICE_GRANT_TOKEN) revoked();
      // Opening one runs a command, so it uses up a grant for a single command. The gateway opens
      // each terminal ID once. Following the output runs nothing.
      const { grantId, singleUse } = await assertDeviceExecAllowed(ctx, input.deviceId, {
        consume: input.access === 'write',
      });
      if (grantId && !singleUse && ctx.workspaceId)
        await new DeviceExecGrantModel(ctx.serverDB, ctx.workspaceId).touch(grantId);
      if (!isOwn) {
        const grant = await workspaceDeviceGrant(ctx.serverDB, ctx, input.deviceId, grantId);
        if (!grant || grant.deviceOwnerId !== device.userId) revoked();
        deviceGrantRevision = grant.deviceGrantRevision;
      }
    }
    const issued = await issueDeviceTicket(
      ctx,
      { deviceGrantRevision, deviceId: input.deviceId },
      input.kind === 'terminal' ? input : undefined,
    );
    return { ...issued, gatewayUrl: config.AGENT_RUNTIME_DEVICE_GATEWAY_URL };
  }),
});
