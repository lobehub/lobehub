// @vitest-environment node
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, createClient } from '@connectrpc/connect';
import { connectNodeAdapter, createConnectTransport } from '@connectrpc/connect-node';
import { HostService, TurnEventSchema } from '@lobechat/proto/agent-runtime/host';
import {
  type SignalRequest,
  SignalResponseSchema,
  SignalStatus,
} from '@lobechat/proto/agent-runtime/signal';
import { TurnService } from '@lobechat/proto/agent-runtime/turn';
import { createRpcHandler, rpcService } from '@lobechat/proto/server';
import { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { internalModelGateway } from '@/server/router-hono/goAgentRuntime';
import { agentRuntimeAccessTable } from '@/server/router-hono/internal-rpc/accessTable';
import { createStandaloneServer } from '@/server/router-hono/standaloneServer';
import { ToolExecutionService } from '@/server/services/toolExecution';
import { drainAfterTasks, requestScope } from '@/server/utils/requestScope';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, deployment as base, ids, request, scope, seed } from './host.testHelper';
import { agentRuntimeHostOptions } from './rpc';
import { hostService } from './service';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const signal = vi.fn(async (_request: SignalRequest) =>
  create(SignalResponseSchema, { status: SignalStatus.ACCEPTED }),
);
const worker = createServer(
  connectNodeAdapter({ routes: (router) => router.service(TurnService, { signal }) }),
);
let deployment: GoAgentRuntimeDeployment;
let host: ReturnType<typeof createStandaloneServer>;
let client: ReturnType<typeof createClient<typeof HostService>>;
const portOf = (server: { address: () => unknown }) => (server.address() as AddressInfo).port;

beforeAll(async () => {
  worker.listen(0, '127.0.0.1');
  await once(worker, 'listening');
  deployment = { ...base, AGENT_RUNTIME_WORKER_URL: `http://127.0.0.1:${portOf(worker)}` };
  const answer = createRpcHandler({
    credentials: [{ name: 'agent-runtime', token: 'host' }],
    routes: [internalModelGateway],
    services: [
      rpcService(HostService, {
        implementation: hostService(db, deployment),
        options: agentRuntimeHostOptions,
      }),
    ],
    table: agentRuntimeAccessTable,
  });
  const app = new Hono().use('*', requestScope()).post('*', (c) => answer(c.req.raw));
  host = createStandaloneServer(app, { host: '127.0.0.1', keepAliveTimeoutMs: 5000, port: 0 });
  await host.listen();
  client = createClient(
    HostService,
    createConnectTransport({
      baseUrl: `http://127.0.0.1:${portOf(host.server)}`,
      httpVersion: '1.1',
      interceptors: [
        (next) => (message) => {
          message.header.set('Authorization', 'Bearer host');
          return next(message);
        },
      ],
    }),
  );
});
beforeEach(() => seed(db));
afterEach(async () => {
  await drainAfterTasks();
  vi.restoreAllMocks();
  signal.mockClear();
});
afterAll(async () => {
  await host.close();
  worker.close();
  worker.closeAllConnections();
  await clean(db);
});

const run = async (stream: AsyncIterable<{ kind: { case?: string; value?: unknown } }>) => {
  const kinds: { case?: string; value?: any }[] = [];
  for await (const { kind } of stream) kinds.push(kind);
  return kinds;
};
function slowTool() {
  const gate = Promise.withResolvers<{ content: string; success: boolean }>();
  const started = Promise.withResolvers<void>();
  let cancel: AbortSignal | undefined;
  const tool = vi
    .spyOn(ToolExecutionService.prototype, 'executeTool')
    .mockImplementation(async (_payload, { abortSignal }) => {
      cancel = abortSignal;
      started.resolve();
      return (await gate.promise) as never;
    });
  return { cancelled: () => cancel!.aborted, finish: gate.resolve, started: started.promise, tool };
}

// The host keeps the replies of earlier tests, so each one makes its own call.
it('finds the running call of an earlier request', async () => {
  const { finish, started, tool } = slowTool();
  const message = await request(undefined, { dispatchId: 'joined' });
  const replies = [run(client.executeTool(message))];
  await started;
  replies.push(run(client.executeTool(message)));
  await new Promise((resolve) => setTimeout(resolve, 100));
  finish({ content: 'done', success: true });
  for (const kinds of await Promise.all(replies)) {
    expect(kinds.map((kind) => kind.case)).toEqual(['accepted', 'result']);
    expect(kinds[1].value).toMatchObject({ content: 'done', success: true });
  }
  expect(tool).toHaveBeenCalledTimes(1);
  expect(signal).not.toHaveBeenCalled();
});

it('finishes a tool whose connection is gone and signals its result', async () => {
  const { cancelled, finish, started, tool } = slowTool();
  const connection = new AbortController();
  const reply = run(
    client.executeTool(await request(undefined, { dispatchId: 'dropped' }), {
      signal: connection.signal,
    }),
  );
  await started;
  connection.abort();
  await expect(reply).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(cancelled()).toBe(false);
  finish({ content: 'done', success: true });
  await vi.waitFor(() => expect(signal).toHaveBeenCalledTimes(1));
  expect(signal.mock.calls[0][0]).toMatchObject({
    kind: { case: 'toolResult', value: { content: 'done', dispatchId: 'dropped' } },
    turnId: ids.turn,
  });
  expect(tool).toHaveBeenCalledTimes(1);
});

it('cancels a tool with the event Go sends for it', async () => {
  const { cancelled, finish, started } = slowTool();
  const reply = run(client.executeTool(await request(undefined, { dispatchId: 'cancelled' })));
  await started;
  await client.onTurnEvent(
    create(TurnEventSchema, {
      eventId: 'cancel',
      kind: { case: 'toolCancelled', value: { dispatchIds: ['cancelled'], reason: 'stop' } },
      scope: { ...scope },
      turnId: ids.turn,
    }),
  );
  await vi.waitFor(() => expect(cancelled()).toBe(true));
  finish({ content: 'stopped', success: false });
  expect((await reply)[1].value).toMatchObject({ content: 'stopped', success: false });
});

it('takes a message of an image, and tells refusals apart', async () => {
  const content = 'x'.repeat(12 * 1024 * 1024);
  const [, { value }] = await run(
    client.executeTool(
      await request(undefined, {
        apiName: 'archive_tool_result',
        argumentsJson: JSON.stringify({ apiName: 'a', content, identifier: 'b' }),
        dispatchId: 'archived',
        internal: true,
      }),
    ),
  );
  expect(value).toMatchObject({ success: true });

  const code = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (error) => ConnectError.from(error).code,
    );
  expect(await code(run(client.executeTool(await request(undefined, { turnId: 'none' }))))).toBe(
    Code.NotFound,
  );
  expect(await code(client.onTurnEvent({ eventId: 'x' }))).toBe(Code.InvalidArgument);
});
