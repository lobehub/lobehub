// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { afterEach, expect, it } from 'vitest';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { InspectResponseSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';

import { type CallBudget, runtimeClient } from './runtimeClient';

let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

async function worker(delayMs: number) {
  const body = toBinary(InspectResponseSchema, create(InspectResponseSchema, { found: true }));
  server = createServer((request, response) => {
    request.resume();
    setTimeout(() => {
      response.writeHead(200, { 'Content-Type': 'application/proto' });
      response.end(body);
    }, delayMs);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    LOOP_SERVICE_TOKEN: 'test',
    LOOP_WORKER_URL: `http://127.0.0.1:${port}`,
  } as LoopDeployment;
}

it('limits the time a transaction spends on the worker in total', async () => {
  const budget: CallBudget = { leftMs: 500 };
  const { dispatch } = runtimeClient(await worker(200), budget);
  await dispatch.inspect({ turnId: 'a' });
  await dispatch.inspect({ turnId: 'a' });
  const started = performance.now();
  await expect(dispatch.inspect({ turnId: 'a' })).rejects.toMatchObject({
    code: Code.Unavailable,
  });
  expect(performance.now() - started).toBeLessThan(180);
});

it('counts parallel calls once', async () => {
  const budget: CallBudget = { leftMs: 1000 };
  const { dispatch } = runtimeClient(await worker(200), budget);
  await Promise.all(Array.from({ length: 6 }, () => dispatch.inspect({ turnId: 'a' })));
  expect(budget.leftMs).toBeGreaterThan(500);
  expect(budget.leftMs).toBeLessThan(810);
});
