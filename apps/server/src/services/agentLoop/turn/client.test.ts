// @vitest-environment node
import { createServer } from 'node:http';
import { inspect } from 'node:util';

import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, expect, it } from 'vitest';

import { deployment } from '../host/host.testHelper';
import { turnClient } from './client';

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const listen = async (answer: Parameters<typeof createServer>[1]) => {
  const server = createServer(answer!);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return (server.address() as { port: number }).port;
};

const failureAt = async (AGENT_RUNTIME_WORKER_URL: string) => {
  const client = turnClient({ ...deployment, AGENT_RUNTIME_WORKER_URL });
  const error = await client.getView({ turnId: 'turn' }).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(ConnectError);
  return error as ConnectError;
};

it('keeps the address of an engine it cannot reach for the log', async () => {
  const port = await listen(() => {});
  servers.pop()!.close();
  const error = await failureAt(`http://127.0.0.1:${port}`);
  expect(error.code).toBe(Code.Unavailable);
  expect(error.message).not.toMatch(/127\.0\.0\.1|ECONNREFUSED/);
  expect(inspect(error)).toContain(`127.0.0.1:${port}`);
});

it('passes on the code of an answer and not its text', async () => {
  const port = await listen((_request, response) => {
    response.writeHead(404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ code: 'not_found', message: 'dial tcp 10.0.0.7:6379' }));
  });
  const error = await failureAt(`http://127.0.0.1:${port}`);
  expect(error.code).toBe(Code.NotFound);
  expect(inspect(error)).not.toContain('10.0.0.7');
});
