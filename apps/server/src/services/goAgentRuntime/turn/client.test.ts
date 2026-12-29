// @vitest-environment node
import { createServer, type IncomingMessage } from 'node:http';
import { inspect } from 'node:util';

import { Code, ConnectError } from '@connectrpc/connect';
import { type InternalTls, openInternalTls } from '@lobechat/proto/tls';
import { createTestCa, createTlsDir } from '@lobechat/proto/tls.testHelper';
import { afterEach, expect, it, vi } from 'vitest';

import { deployment } from '../host/host.testHelper';
import { turnClient } from './client';

const own = vi.hoisted(() => ({ tls: undefined as InternalTls | undefined }));
vi.mock('@/libs/internalTls', () => ({ internalTls: () => own.tls }));

const servers: { close: () => unknown }[] = [];
afterEach(() => {
  own.tls = undefined;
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

it('shows its certificate to an engine at an https address, and no token', async () => {
  const ca = await createTestCa();
  const open = async (service: string) => {
    const tls = openInternalTls(createTlsDir(await ca.production(service), ca));
    servers.push(tls);
    return tls;
  };
  own.tls = await open('lobehub');
  const engine = await open('agent-runtime');
  const heard: [caller: string | undefined, authorization: string | undefined][] = [];
  const hear = (caller: string | undefined, { headers }: IncomingMessage) =>
    heard.push([caller, headers.authorization]);
  const server = engine.createServer((request, response) => {
    hear(engine.callerOf(request.socket), request);
    response.writeHead(404).end();
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  await failureAt(`https://localhost:${(server.address() as { port: number }).port}`);
  expect(heard).toEqual([['lobehub', undefined]]);

  // An engine that is still at its old address keeps the token.
  const port = await listen((request, response) => {
    hear(undefined, request);
    response.writeHead(404).end();
  });
  await failureAt(`http://127.0.0.1:${port}`);
  expect(heard[1]).toEqual([undefined, `Bearer ${deployment.AGENT_RUNTIME_SERVICE_TOKEN}`]);
});
