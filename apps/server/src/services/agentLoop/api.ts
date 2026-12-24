import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  loopActionClaimInputSchema,
  loopActionClaimResultSchema,
  loopActionDecisionSchema,
  loopBrowserTimingSchema,
  loopCommandInputSchema,
  loopCompactionInputSchema,
  loopReceiptInputSchema,
  loopReceiptResultSchema,
  loopToolAnswerSchema,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { SignJWT } from 'jose';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { router } from '@/libs/trpc/lambda';
import { requireLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ClaimRequestSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { aiAgentBaseProcedure } from '@/server/routers/lambda/aiAgent/procedures';
import {
  assertDeviceExecAllowed,
  assertDeviceOperable,
} from '@/server/routers/lambda/device/guards';
import { deviceProcedure } from '@/server/routers/lambda/device/procedures';

import { claim, makeReceipt, receiptChange, record, verifyGrant } from './actions';
import { actionOwner, decisionOwner, lockAction } from './actionState';
import { ConversationBusy } from './admissionError';
import { recordBrowserTiming } from './browserTiming';
import { decideProxy, proxyOwner } from './code/ledger';
import { contextSummary } from './contextSummary';
import { receiveExternal } from './external/ingress';
import { externalInput } from './external/wire';
import { scheduleCommand, submitCommand } from './inbox';
import { change } from './mutation';
import { compactContext, contextQuery, previewContext } from './previewContext';
import { refreshPlan } from './sourceRefresh';
import { revoked } from './state';
import { decideForOwner } from './successor';
import { prepareReceipt } from './toolResult';
import { deviceMcpInput, redeemDeviceMcp } from './toolSessions/device';
import { answerInput, getInput } from './toolSessions/state';
import { controlledTurn, readPlan, readTurn } from './transaction';
import { authorizeProjection, pendingActions, snapshot } from './views';
import { workspaceDeviceGrant } from './workspaceDevice';

const id = z.string().min(1).max(512);
// Preserve the RPC contract when the executor reports a stale revision.
// Keep private Connect details (receipts, tool arguments) on the host.
const read = aiAgentBaseProcedure.use(async ({ next }) => {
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
const write = read.use(withScopedPermission('message:create'));
const deviceId = z.string().min(1).max(128);
export const pendingQuery = z.object({ topicId: id, threadId: id.optional() });
export const ticket = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('device'), deviceId }),
  z.object({
    kind: z.literal('terminal'),
    deviceId,
    terminalId: id,
    access: z.enum(['read', 'write']),
  }),
]);

/** Owner-facing procedures mounted on the main lambda router. */
export const loopApi = router({
  pendingActions: read
    .input(pendingQuery)
    .query(({ ctx, input }) => pendingActions(ctx.serverDB, requireLoopDeployment(), ctx, input)),
  compactContext: read
    .use(withScopedPermission('message:update'))
    .input(loopCompactionInputSchema.strict())
    .mutation(({ ctx, input, signal }) => compactContext(ctx.serverDB, ctx, input, signal)),
  previewContext: read
    .input(contextQuery)
    .query(({ ctx, input }) => previewContext(ctx.serverDB, requireLoopDeployment(), ctx, input)),
  contextSummary: read.input(id).query(async ({ ctx, input }) => {
    const config = requireLoopDeployment();
    const turn = await readTurn(ctx.serverDB, config, input);
    return contextSummary(turn, config, ctx);
  }),
  view: read.input(id).query(async ({ ctx, input }) => {
    const config = requireLoopDeployment();
    const turn = await readTurn(ctx.serverDB, config, input);
    return snapshot(turn, config, ctx);
  }),
  command: write
    .input(z.object({ turnId: id, body: loopCommandInputSchema }))
    .mutation(async ({ ctx, input }) => {
      const config = requireLoopDeployment();
      const accepted = await controlledTurn(
        ctx.serverDB,
        config,
        input.turnId,
        {
          ...change('input', input.body.commandId, ctx.userId, input.body),
          finish: input.body.kind === 'stop',
        },
        async (turn) => {
          await authorizeProjection(turn, ctx, true);
          const outcome = await submitCommand(turn, input.body, ctx.userId);
          // A route switch changes the explicit activation and instruction
          // surface. Publish the matching projection before a preview can see it.
          if (input.body.kind === 'switch' && !outcome.result.duplicate)
            await refreshPlan(turn, config);
          return outcome;
        },
        (snapshot) => authorizeProjection(snapshot, ctx, true),
      );
      scheduleCommand(ctx.serverDB, config, accepted.eventId);
      return accepted.result;
    }),
  getInput: write
    .input(z.object({ actionId: id }))
    .query(({ ctx, input }) =>
      getInput(ctx.serverDB, requireLoopDeployment(), ctx, input.actionId),
    ),
  answerInput: write
    .input(z.object({ actionId: id, body: loopToolAnswerSchema }))
    .mutation(({ ctx, input }) =>
      answerInput(ctx.serverDB, requireLoopDeployment(), ctx, input.actionId, input.body),
    ),
  decision: write
    .input(z.object({ actionId: id, body: loopActionDecisionSchema }))
    .mutation(async ({ ctx, input }) => {
      const config = requireLoopDeployment();
      if (/^code_[\w-]+\.[a-f0-9]{64}$/.test(input.actionId)) {
        const { owner, parent } = await proxyOwner(ctx.serverDB, input.actionId);
        return controlledTurn(
          ctx.serverDB,
          config,
          owner,
          change('input', input.body.commandId, ctx.userId, input),
          async (turn) => {
            if ((await authorizeProjection(turn, ctx, true)) !== 'owner') revoked();
            return decideProxy(turn, parent, input.actionId, input.body, ctx.userId);
          },
          async (snapshot) => {
            if ((await authorizeProjection(snapshot, ctx, true)) !== 'owner') revoked();
          },
        );
      }
      const owner = await decisionOwner(ctx.serverDB, input.actionId);
      return decideForOwner(
        ctx.serverDB,
        config,
        owner,
        input.actionId,
        input.body,
        ctx.userId,
        async (turn) => {
          if ((await authorizeProjection(turn, ctx, true)) !== 'owner') revoked();
        },
      );
    }),
  claim: write
    .input(z.object({ actionId: id, body: loopActionClaimInputSchema }))
    .mutation(async ({ ctx, input }) => {
      const config = requireLoopDeployment();
      const owner = await actionOwner(ctx.serverDB, input.actionId);
      const result = await controlledTurn(
        ctx.serverDB,
        config,
        owner,
        change('claim', input.actionId + '/' + input.body.claimId, ctx.userId, input),
        async (turn) => {
          if ((await authorizeProjection(turn, ctx, true)) !== 'owner') revoked();
          const { claimId, argsDigest, target, version } = input.body;
          const accepted = await claim(
            turn,
            config,
            create(ClaimRequestSchema, {
              turnId: owner,
              epoch: BigInt(turn.state.epoch),
              actionId: input.actionId,
              executor: 'browser',
              claimId,
              argsDigest: Buffer.from(argsDigest, 'hex'),
              target,
              version: BigInt(version),
            }),
            true,
          );
          // The call was closed meanwhile. Its card already shows the reason.
          if (accepted.alreadyDispatched) return accepted;
          const definition = (await readPlan(turn)).tools.find(
            (t) => t.name === accepted.action?.proposal?.call?.name,
          );
          const call = accepted.action?.proposal?.call;
          if (!call || !definition) revoked();
          return {
            ...accepted,
            browserTool: {
              apiName: definition.apiName,
              identifier: definition.namespace,
              arguments: call.argumentsJson,
              callId: call.id,
              agentId: turn.row.agentId,
              topicId: turn.row.topicId,
              assistantMessageId: turn.state.assistantMessageId,
            },
          };
        },
        async (snapshot) => {
          if ((await authorizeProjection(snapshot, ctx, true)) !== 'owner') revoked();
        },
      );
      return loopActionClaimResultSchema.parse({
        ...result,
        expiresAtMs: Number(result.expiresAtMs),
      });
    }),
  receipt: write
    .input(z.object({ actionId: id, body: loopReceiptInputSchema }))
    .mutation(async ({ ctx, input }) => {
      const config = requireLoopDeployment();
      const owner = await actionOwner(ctx.serverDB, input.actionId);
      const { body } = input;
      const receipt = makeReceipt(
        input.actionId,
        body.dispatchId,
        body.receiptId,
        body.status,
        body.resultJson,
        body.startedAtMs,
        body.finishedAtMs,
      );
      const kept = await prepareReceipt(
        ctx.serverDB,
        config,
        { actionId: input.actionId, turnId: owner },
        receipt,
        async (turn) => {
          if ((await authorizeProjection(turn, ctx, true)) !== 'owner') revoked();
        },
      );
      const result = await controlledTurn(
        ctx.serverDB,
        config,
        owner,
        receiptChange(input.actionId, body),
        async (turn) => {
          if ((await authorizeProjection(turn, ctx, true)) !== 'owner') revoked();
          const stored = await lockAction(turn, input.actionId);
          if (stored.executor !== 'browser') revoked();
          verifyGrant(config, stored, body.grant);
          return record(turn, stored, receipt, undefined, undefined, undefined, undefined, kept);
        },
        async (snapshot) => {
          if ((await authorizeProjection(snapshot, ctx, true)) !== 'owner') revoked();
        },
      );
      scheduleCommand(ctx.serverDB, config, result.eventId);
      const { response } = result;
      return loopReceiptResultSchema.parse({
        ...response,
        version: Number(response.version),
        acceptedSeq: Number(response.acceptedSeq),
      });
    }),
});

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
