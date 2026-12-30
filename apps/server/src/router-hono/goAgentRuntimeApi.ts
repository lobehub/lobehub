import { timingSafeEqual } from 'node:crypto';

import { Code, ConnectError } from '@connectrpc/connect';
import { isGoOperation } from '@lobechat/const/operationId';
import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { getServerDB } from '@/database/core/db-adaptor';
import { agentOperations } from '@/database/schemas';
import { createLambdaContext } from '@/libs/trpc/lambda/context';
import {
  readGoAgentRuntimeDeployment,
  traceReadService,
} from '@/server/modules/GoAgentRuntime/configuration';
import { DeviceExecNeedsApproval } from '@/server/routers/lambda/device/guards';
import { goAgentRuntimeHttpApi, ticket } from '@/server/services/goAgentRuntime/api';
import { revoked } from '@/server/services/goAgentRuntime/scope';
import { acceptedTurn } from '@/server/services/goAgentRuntime/start/launch';
import {
  resolveTerminalGrant,
  terminalGrantInput,
} from '@/server/services/goAgentRuntime/terminalGrant';
import { resolveTraceRequest, traceRequest } from '@/server/services/goAgentRuntime/traceAccess';
import { turnServices } from '@/server/services/goAgentRuntime/turn/services';
import { stopTurn } from '@/server/services/goAgentRuntime/turn/stop';

import { deviceGatewayServiceAuth } from './agent/middlewares/deviceGatewayServiceAuth';
import { observeTurnBrowserTiming } from './lifecycle/metrics/turnBrowser';
import { noStore } from './middlewares/noStore';

function authenticated(c: Context, token?: string) {
  if (!token) return false;
  const actual = Buffer.from(c.req.header('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function failure(error: unknown, c: Context) {
  // The CLI asks for the approval this names and waits for it.
  if (error instanceof DeviceExecNeedsApproval)
    return c.json({ error: error.code, message: error.message }, 403);
  if (error instanceof TRPCError) {
    const status =
      error.code === 'UNAUTHORIZED'
        ? 401
        : error.code === 'FORBIDDEN'
          ? 403
          : error.code === 'NOT_FOUND'
            ? 404
            : error.code === 'BAD_REQUEST'
              ? 400
              : error.code === 'CONFLICT' || error.code === 'PRECONDITION_FAILED'
                ? 409
                : error.code === 'PAYLOAD_TOO_LARGE'
                  ? 413
                  : 503;
    if (status !== 503) return c.json({ error: error.code }, status);
    error = error.cause;
  }
  if (error instanceof ConnectError) {
    const status =
      error.code === Code.InvalidArgument
        ? 400
        : error.code === Code.NotFound
          ? 404
          : error.code === Code.PermissionDenied
            ? 403
            : [Code.AlreadyExists, Code.FailedPrecondition, Code.Aborted].includes(error.code)
              ? 409
              : 503;
    if (status !== 503) return c.json({ error: Code[error.code] }, status);
  }
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return c.json({ error: 'Invalid request' }, 400);
  return c.json({ error: 'Agent Runtime is not available' }, 503);
}

const deviceResult = z.object({
  engine: z.literal('go-v1'),
  actionId: z.string().min(1),
  dispatchId: z.string().min(1),
  operationId: z.string().refine(isGoOperation),
  toolCallId: z.string().min(1),
  userId: z.string().min(1),
  workspaceId: z.string().optional(),
  deviceId: z.string().min(1),
  result: z.object({
    success: z.boolean(),
    content: z.string().nullable().optional(),
    error: z.unknown().optional(),
    state: z.unknown().optional(),
    executionTimeMs: z.number().nonnegative().optional(),
  }),
});

/**
 * The device gateway reports the late results of both engines here, each with
 * the credential it got for that engine. The credential of Go only reaches the
 * turns of Go.
 */
export function deviceReceiptAuth(): MiddlewareHandler {
  const authenticateLegacy = deviceGatewayServiceAuth();
  return async (c, next) => {
    const config = readGoAgentRuntimeDeployment();
    if (!config || !authenticated(c, config.AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN))
      return authenticateLegacy(c, next);
    try {
      const { operationId } = deviceResult.parse(await c.req.json());
      const [turn] = await (
        await getServerDB()
      )
        .select({ metadata: agentOperations.metadata })
        .from(agentOperations)
        .where(eq(agentOperations.id, operationId));
      if (!turn || !acceptedTurn(turn)?.ask) return c.json({ error: 'NOT_FOUND' }, 404);
    } catch (error) {
      return failure(error, c);
    }
    return next();
  };
}

const adminInput = z.object({
  deploymentId: z.string().min(1),
  commandId: z.string().min(1).max(128),
  actorId: z.string().min(1).max(256),
  reason: z.string().trim().min(1).max(512),
});

const app = new Hono();
app.use('*', noStore());
app.use('*', bodyLimit({ maxSize: 8 * 1024 * 1024 }));
app.use('*', async (c, next) => {
  if (
    c.req.method === 'POST' &&
    !/^application\/json(?:;|$)/i.test(c.req.header('content-type') ?? '')
  ) {
    return c.json({ error: 'JSON required' }, 415);
  }
  return next();
});
app.onError((error, c) => failure(error, c));

// Steps of running turns for DC, which has its own key: reading needs neither a
// running Go gateway nor a turn-control credential.
app.post('/internal/trace-access', bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
  const config = traceReadService();
  if (!config || !authenticated(c, config.token)) return c.json({ error: 'Forbidden' }, 403);
  const input = traceRequest.parse(await c.req.json());
  if (input.deploymentId !== config.deploymentId) return c.json({ error: 'Forbidden' }, 403);
  return c.json(await resolveTraceRequest(await getServerDB(), input));
});
app.use('*', async (c, next) => (readGoAgentRuntimeDeployment() ? next() : c.notFound()));

app.post('/internal/device-grant', bodyLimit({ maxSize: 2048 }), async (c) => {
  const config = readGoAgentRuntimeDeployment();
  if (
    !config?.AGENT_RUNTIME_DEVICE_GATEWAY_URL ||
    !authenticated(c, config.AGENT_RUNTIME_DEVICE_GRANT_TOKEN)
  )
    return c.json({ error: 'Forbidden' }, 403);
  const input = terminalGrantInput.parse(await c.req.json());
  return c.json(await resolveTerminalGrant(await getServerDB(), input));
});

app.post('/admin/turns/:turnId/stop', async (c) => {
  const config = readGoAgentRuntimeDeployment();
  if (!config || !authenticated(c, config.AGENT_RUNTIME_ADMIN_TOKEN))
    return c.json({ error: 'Forbidden' }, 403);
  const input = adminInput.parse(await c.req.json());
  if (input.deploymentId !== config.AGENT_RUNTIME_DEPLOYMENT_ID) revoked();
  const db = await getServerDB();
  const turnId = c.req.param('turnId');
  await stopTurn(turnServices(db, config), turnId, {
    actorId: 'admin:' + input.actorId,
    reason: input.reason,
    signalId: 'admin:' + input.commandId,
  });
  return c.json({ turnId });
});

async function caller(c: Context) {
  return goAgentRuntimeHttpApi.createCaller(await createLambdaContext(c.req.raw));
}

app.post('/views/:operationId/timing', bodyLimit({ maxSize: 1024 }), async (c) => {
  const recorded = await (
    await caller(c)
  ).browserTiming({
    operationId: c.req.param('operationId'),
    timing: await c.req.json(),
  });
  if (recorded) observeTurnBrowserTiming(recorded);
  // The receipt must not disclose another user's operation or a prior observation.
  return c.json({ ok: true });
});
for (const kind of ['device', 'terminal'] as const) {
  app.post('/tickets/' + kind, async (c) =>
    c.json(await (await caller(c)).ticket(ticket.parse({ ...(await c.req.json()), kind }))),
  );
}

export default app;
