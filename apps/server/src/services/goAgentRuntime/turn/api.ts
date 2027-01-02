import { Code, ConnectError } from '@connectrpc/connect';
import {
  turnClaimInputSchema,
  turnClientResultSchema,
  turnCommandInputSchema,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { router } from '@/libs/trpc/lambda';
import { requireGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { issueGatewayTicket } from '@/server/modules/GoAgentRuntime/tickets';
import { aiAgentBaseProcedure } from '@/server/routers/lambda/aiAgent/procedures';

import { openTurn } from './access';
import { claimTool, receiveTool } from './clientTools';
import { contextQuery, contextSummary, previewContext } from './context';
import { switchModel } from './model';
import { turnServices } from './services';
import { stopForUser } from './stop';
import { threadTurn, turnSnapshot } from './view';

const id = z.string().min(1).max(512);

const codes: Partial<Record<Code, TRPCError['code']>> = {
  [Code.Aborted]: 'CONFLICT',
  [Code.AlreadyExists]: 'CONFLICT',
  [Code.FailedPrecondition]: 'CONFLICT',
  [Code.InvalidArgument]: 'BAD_REQUEST',
  [Code.NotFound]: 'NOT_FOUND',
  [Code.PermissionDenied]: 'FORBIDDEN',
};

/** What Go answers may hold more than its caller should see, so only the status goes on. */
const read = aiAgentBaseProcedure.use(async ({ next }) => {
  const result = await next();
  if (result.ok || !(result.error.cause instanceof ConnectError)) return result;
  throw new TRPCError({ code: codes[result.error.cause.code] ?? 'SERVICE_UNAVAILABLE' });
});
const write = read.use(withScopedPermission('message:create'));

/** What a client that shows a turn reads of it and does to it. */
export const goAgentRuntimeApi = router({
  claim: write
    .input(turnClaimInputSchema)
    .mutation(
      async ({ ctx, input }) => (await claimTool(turnServices(ctx.serverDB), ctx, input)) ?? null,
    ),
  command: write
    .input(z.object({ body: turnCommandInputSchema, turnId: id }))
    .mutation(async ({ ctx, input: { body, turnId } }) => {
      if (body.kind === 'switch') {
        await switchModel(turnServices(ctx.serverDB), ctx, turnId, body);
      } else {
        await openTurn(ctx.serverDB, turnId, ctx, { control: true });
        await stopForUser(ctx.serverDB, turnId, ctx.userId);
      }
      return { turnId };
    }),
  contextSummary: read
    .input(id)
    .query(({ ctx, input }) => contextSummary(turnServices(ctx.serverDB), ctx, input)),
  previewContext: read
    .input(contextQuery)
    .query(({ ctx, input }) => previewContext(turnServices(ctx.serverDB), ctx, input)),
  receipt: write.input(turnClientResultSchema).mutation(async ({ ctx, input }) => ({
    taken: await receiveTool(turnServices(ctx.serverDB), ctx, input),
  })),
  threadRun: read.input(z.object({ threadId: id, topicId: id })).query(async ({ ctx, input }) => ({
    runningOperation: (await threadTurn(ctx.serverDB, ctx, input))?.marker,
  })),
  /**
   * Opens the output of this turn at the gateway. A run and a scoped API key may have it, unlike
   * `aiAgent.issueGatewayUserToken`, which opens all runs of the user.
   */
  ticket: read.input(id).query(async ({ ctx, input }) => {
    requireGoAgentRuntimeDeployment();
    const { scope } = await openTurn(ctx.serverDB, input, ctx);
    return { token: await issueGatewayTicket(ctx.userId, { operationId: input, scope }) };
  }),
  view: read
    .input(id)
    .query(({ ctx, input }) => turnSnapshot(turnServices(ctx.serverDB), ctx, input)),
});
