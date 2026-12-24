import { Code, ConnectError } from '@connectrpc/connect';
import { loopBrowserTimingSchema } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { SignJWT } from 'jose';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { router } from '@/libs/trpc/lambda';
import { requireLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { aiAgentBaseProcedure } from '@/server/routers/lambda/aiAgent/procedures';
import {
  assertDeviceExecAllowed,
  assertDeviceOperable,
} from '@/server/routers/lambda/device/guards';
import { deviceProcedure } from '@/server/routers/lambda/device/procedures';

import { ConversationBusy } from './admissionError';
import { recordBrowserTiming } from './browserTiming';
import { receiveExternal } from './external/ingress';
import { externalInput } from './external/wire';
import { revoked } from './state';
import { deviceMcpInput, redeemDeviceMcp } from './toolSessions/device';
import { workspaceDeviceGrant } from './workspaceDevice';

const id = z.string().min(1).max(512);
// Preserve the RPC contract when the executor reports a stale revision.
// Keep private Connect details (receipts, tool arguments) on the host.
const base = aiAgentBaseProcedure.use(async ({ next }) => {
  const result = await next();
  if (result.ok || !(result.error.cause instanceof ConnectError)) return result;
  const { code } = result.error.cause;
  if (result.error.cause instanceof ConversationBusy)
    throw new TRPCError({ code: 'CONFLICT', message: result.error.cause.rawMessage });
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
  z.object({ kind: z.literal('device'), deviceId }),
  z.object({
    kind: z.literal('terminal'),
    deviceId,
    terminalId: id,
    access: z.enum(['read', 'write']),
  }),
]);

/** Private adapters for the device process and pagehide keepalive only. */
export const loopHttpApi = router({
  browserTiming: write
    .input(
      z.object({
        operationId: z.string().regex(/^op_go_[\da-f]{32}$/),
        timing: loopBrowserTimingSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const recorded = await recordBrowserTiming(
        ctx.serverDB,
        requireLoopDeployment().LOOP_DEPLOYMENT_ID,
        ctx,
        input.operationId,
        input.timing,
      );
      return recorded ? input.timing : null;
    }),
  deviceMcp: deviceProcedure
    .use(withScopedPermission('message:create'))
    .input(deviceMcpInput)
    .mutation(async ({ ctx, input }) => {
      const device = ctx.workspaceId
        ? await ctx.deviceModel.findWorkspaceDeviceById(input.deviceId)
        : await ctx.deviceModel.findPersonalByDeviceId(input.deviceId);
      if (!device || device.userId !== ctx.userId) revoked();
      await assertDeviceOperable(ctx, input.deviceId, 'dispatch an MCP tool');
      await assertDeviceExecAllowed(ctx, input.deviceId);
      const { invocation } = await redeemDeviceMcp(
        ctx.serverDB,
        requireLoopDeployment(),
        ctx,
        input,
      );
      return invocation;
    }),
  external: deviceProcedure
    .use(withScopedPermission('message:create'))
    .input(z.object({ turnId: id, body: externalInput }))
    .mutation(async ({ ctx, input }) => {
      const { deviceId } = input.body;
      const device = ctx.workspaceId
        ? await ctx.deviceModel.findWorkspaceDeviceById(deviceId)
        : await ctx.deviceModel.findPersonalByDeviceId(deviceId);
      if (!device || device.userId !== ctx.userId) revoked();
      await assertDeviceOperable(ctx, deviceId, 'stream a delegated agent');
      await assertDeviceExecAllowed(ctx, deviceId);
      return receiveExternal(ctx.serverDB, requireLoopDeployment(), input.turnId, ctx, input.body);
    }),
  ticket: deviceProcedure.input(ticket).mutation(async ({ ctx, input }) => {
    const config = requireLoopDeployment();
    if (!config.LOOP_DEVICE_GATEWAY_URL || !config.LOOP_DEVICE_RECEIPT_TOKEN)
      throw new TRPCError({ code: 'PRECONDITION_FAILED' });
    const device = ctx.workspaceId
      ? await ctx.deviceModel.findWorkspaceDeviceById(input.deviceId)
      : await ctx.deviceModel.findPersonalByDeviceId(input.deviceId);
    if (!device) throw new TRPCError({ code: 'NOT_FOUND' });
    if (input.kind === 'device' && device.userId !== ctx.userId) revoked();
    await assertDeviceOperable(ctx, input.deviceId, 'connect a device');
    let deviceGrantRevision: string | undefined;
    if (input.kind === 'terminal') {
      await assertDeviceExecAllowed(ctx, input.deviceId);
      if (device.userId !== ctx.userId) {
        if (!config.LOOP_DEVICE_GRANT_TOKEN) revoked();
        const grant = await workspaceDeviceGrant(ctx.serverDB, ctx, input.deviceId);
        if (!grant || grant.deviceOwnerId !== device.userId) revoked();
        deviceGrantRevision = grant.deviceGrantRevision;
      }
    }
    const expiresAt = Math.floor(Date.now() / 1000) + 300;
    const token = await new SignJWT({
      deviceGrantRevision,
      deviceId: input.deviceId,
      workspaceId: ctx.workspaceId,
      ...(input.kind === 'terminal' && { access: input.access, terminalId: input.terminalId }),
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(ctx.userId)
      .setIssuer('urn:lobehub:loop')
      .setAudience('urn:lobehub:loop:' + input.kind)
      .setIssuedAt()
      .setExpirationTime(expiresAt)
      .sign(new TextEncoder().encode(config.LOOP_GATEWAY_JWT_SECRET));
    return { token, gatewayUrl: config.LOOP_DEVICE_GATEWAY_URL, expiresAtMs: expiresAt * 1000 };
  }),
});
