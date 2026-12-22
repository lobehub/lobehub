import { timingSafeEqual } from 'node:crypto';

import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { getServerDB } from '@/database/core/db-adaptor';
import { createLambdaContext } from '@/libs/trpc/lambda/context';
import {
  type LoopDeployment,
  readLoopDeployment,
  traceReadService,
} from '@/server/modules/AgentLoop/configuration';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { makeReceipt, record } from '@/server/services/agentLoop/actions';
import { asAction, lockAction } from '@/server/services/agentLoop/actionState';
import { loopApi, pendingQuery, ticket } from '@/server/services/agentLoop/api';
import { appendCommand, replay, scheduleCommand } from '@/server/services/agentLoop/inbox';
import { contextQuery } from '@/server/services/agentLoop/previewContext';
import { fenced, revoked, sha256 } from '@/server/services/agentLoop/state';
import {
  resolveTerminalGrant,
  terminalGrantInput,
} from '@/server/services/agentLoop/terminalGrant';
import {
  authorizeTraceReads,
  traceAccessInput,
} from '@/server/services/agentLoop/traceArchive/authority';
import { withLockedTurn } from '@/server/services/agentLoop/transaction';
import { receiptSubject } from '@/server/services/agentLoop/workspaceDevice';

import { deviceGatewayServiceAuth } from './agent/middlewares/deviceGatewayServiceAuth';
import { observeLoopBrowserTiming } from './lifecycle/metrics/loopBrowser';
import { noStore } from './middlewares/noStore';

function authenticated(c: Context, token?: string) {
  if (!token) return false;
  const actual = Buffer.from(c.req.header('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function failure(error: unknown, c: Context) {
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
  return c.json({ error: 'Loop service unavailable' }, 503);
}

const deviceResult = z.object({
  engine: z.literal('go-v1'),
  actionId: z.string().min(1),
  dispatchId: z.string().min(1),
  operationId: z.string().startsWith('op_go_').min(7),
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

// Select the credential before parsing the body. A Go callback terminates
// here. Only the legacy authenticator may advance to the legacy handler.
export function deviceReceiptAuth(): MiddlewareHandler {
  const authenticateLegacy = deviceGatewayServiceAuth();
  return async (c, next) => {
    const config = readLoopDeployment();
    if (config && authenticated(c, config.LOOP_DEVICE_RECEIPT_TOKEN))
      return acceptLoopReceipt(c, config);
    return authenticateLegacy(c, next);
  };
}

async function acceptLoopReceipt(c: Context, config: LoopDeployment) {
  try {
    const input = deviceResult.parse(await c.req.json());
    const db = await getServerDB();
    const result = await withLockedTurn(db, config, input.operationId, async (turn) => {
      const { row } = turn;
      const stored = await lockAction(turn, input.actionId);
      const proposal = asAction(stored).proposal;
      if (
        stored.executor !== 'device' ||
        receiptSubject(row, proposal) !== input.userId ||
        row.workspaceId !== (input.workspaceId ?? null) ||
        input.deviceId !== proposal?.target ||
        input.toolCallId !== proposal?.call?.id
      )
        revoked();
      const finished = Date.now();
      return record(
        turn,
        stored,
        makeReceipt(
          input.actionId,
          input.dispatchId,
          'device:' + input.dispatchId,
          input.result.success ? 'completed' : 'failed',
          JSON.stringify(input.result),
          finished - Math.round(input.result.executionTimeMs ?? 0),
          finished,
        ),
      );
    });
    scheduleCommand(db, config, result.eventId);
    return c.json({
      acceptedSeq: Number(result.response.acceptedSeq),
      duplicate: result.response.duplicate,
    });
  } catch (error) {
    return failure(error, c);
  }
}

const adminInput = z.object({
  deploymentId: z.string().min(1),
  commandId: z.string().min(1).max(128),
  actorId: z.string().min(1).max(256),
  generation: z.number().int().positive().optional(),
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

// A DC read is separately provisioned. A legacy-only host needs neither a
// running Go gateway nor a turn-control credential to check its own traces.
app.post('/internal/trace-access', bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
  const config = traceReadService();
  if (!config || !authenticated(c, config.token)) return c.json({ error: 'Forbidden' }, 403);
  const input = traceAccessInput.parse(await c.req.json());
  if (input.deploymentId !== config.deploymentId) return c.json({ error: 'Forbidden' }, 403);
  return c.json(await authorizeTraceReads(await getServerDB(), input));
});
app.use('*', async (c, next) => (readLoopDeployment() ? next() : c.notFound()));

app.post('/internal/device-grant', bodyLimit({ maxSize: 2048 }), async (c) => {
  const config = readLoopDeployment();
  if (!config?.LOOP_DEVICE_GATEWAY_URL || !authenticated(c, config.LOOP_DEVICE_GRANT_TOKEN))
    return c.json({ error: 'Forbidden' }, 403);
  const input = terminalGrantInput.parse(await c.req.json());
  return c.json(await resolveTerminalGrant(await getServerDB(), input));
});

app.post('/admin/turns/:turnId/stop', async (c) => {
  const config = readLoopDeployment();
  if (!config || !authenticated(c, config.LOOP_ADMIN_TOKEN))
    return c.json({ error: 'Forbidden' }, 403);
  const input = adminInput.parse(await c.req.json());
  if (input.deploymentId !== config.LOOP_DEPLOYMENT_ID) revoked();
  const db = await getServerDB();
  const accepted = await withLockedTurn(db, config, c.req.param('turnId'), async (turn) => {
    const digest = sha256(JSON.stringify(input));
    const commandId = 'admin:' + input.commandId;
    const prior = await replay(turn, commandId, digest);
    if (prior) return { eventId: undefined, result: prior };
    if (input.generation !== undefined && input.generation !== turn.state.generation) fenced();
    return appendCommand(
      turn,
      create(CommandSchema, {
        actorId: 'admin:' + input.actorId,
        commandId,
        kind: 'stop',
        text: input.reason,
      }),
      digest,
    );
  });
  scheduleCommand(db, config, accepted.eventId);
  return c.json(accepted.result);
});

async function caller(c: Context) {
  return loopApi.createCaller(await createLambdaContext(c.req.raw));
}

app.get('/actions', async (c) =>
  c.json(await (await caller(c)).pendingActions(pendingQuery.parse(c.req.query()))),
);
app.get('/views/:operationId', async (c) =>
  c.json(await (await caller(c)).view(c.req.param('operationId'))),
);
app.post('/views/:operationId/timing', bodyLimit({ maxSize: 1024 }), async (c) => {
  const recorded = await (
    await caller(c)
  ).browserTiming({
    operationId: c.req.param('operationId'),
    timing: await c.req.json(),
  });
  if (recorded) observeLoopBrowserTiming(recorded);
  // The receipt must not disclose another user's operation or a prior observation.
  return c.json({ ok: true });
});
app.get('/context', async (c) =>
  c.json(await (await caller(c)).previewContext(contextQuery.parse(c.req.query()))),
);
app.post('/context/compact', bodyLimit({ maxSize: 4096 }), async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(await (await caller(c)).compactContext(await c.req.json()));
});
app.get('/context/:operationId', async (c) =>
  c.json(await (await caller(c)).contextSummary(c.req.param('operationId'))),
);
app.post('/device/mcp', bodyLimit({ maxSize: 4096 }), async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(await (await caller(c)).deviceMcp(await c.req.json()));
});
app.post('/turns/:turnId/external', bodyLimit({ maxSize: 640 * 1024 }), async (c) =>
  c.json(
    await (await caller(c)).external({ turnId: c.req.param('turnId'), body: await c.req.json() }),
  ),
);
app.post('/turns/:turnId/commands', async (c) =>
  c.json(
    await (
      await caller(c)
    ).command({
      turnId: c.req.param('turnId'),
      body: await c.req.json(),
    }),
  ),
);
app.get('/actions/:actionId/input', async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(await (await caller(c)).getInput({ actionId: c.req.param('actionId') }));
});
app.post('/actions/:actionId/input', async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(
    await (
      await caller(c)
    ).answerInput({ actionId: c.req.param('actionId'), body: await c.req.json() }),
  );
});
for (const kind of ['claim', 'receipt', 'decision'] as const) {
  app.post('/actions/:actionId/' + kind, async (c) =>
    c.json(
      await (
        await caller(c)
      )[kind]({
        actionId: c.req.param('actionId')!,
        body: await c.req.json(),
      }),
    ),
  );
}
for (const kind of ['device', 'terminal'] as const) {
  app.post('/tickets/' + kind, async (c) =>
    c.json(await (await caller(c)).ticket(ticket.parse({ ...(await c.req.json()), kind }))),
  );
}

export default app;
