// @vitest-environment node
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { forwardToGoApi } from './forward';

const env = vi.hoisted(() => ({ GO_API_URL: undefined as string | undefined }));
vi.mock('@/envs/goApi', () => ({ goApiEnv: env }));

const app = new Hono().all('/rpc/*', forwardToGoApi);
const path = '/rpc/lobehub.api.v1.StatsService/RankModels';
const call = (init?: RequestInit) =>
  app.request(path, {
    body: '{}',
    headers: { 'connection': 'close', 'content-type': 'application/json', 'cookie': 'a=b' },
    method: 'POST',
    ...init,
  });

describe('forwardToGoApi', () => {
  let server: Server;
  let received: { body: string; request: IncomingMessage } | undefined;

  beforeAll(async () => {
    server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      received = { body, request };
      response.writeHead(401, { 'content-type': 'application/json', 'x-auth-required': 'true' });
      response.end('{"code":"unauthenticated"}');
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
  });
  afterAll(() => server.close());
  beforeEach(() => {
    received = undefined;
    env.GO_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  it('passes the request on, and the answer back', async () => {
    const answer = await call();

    expect(received?.request.url).toBe(path);
    expect(received?.request.method).toBe('POST');
    expect(received?.request.headers.cookie).toBe('a=b');
    expect(received?.body).toBe('{}');
    expect(answer.status).toBe(401);
    expect(answer.headers.get('x-auth-required')).toBe('true');
    expect(answer.headers.get('content-length')).toBeNull();
    await expect(answer.json()).resolves.toEqual({ code: 'unauthenticated' });
  });

  it('says that there is no service', async () => {
    env.GO_API_URL = undefined;
    const answer = await call();

    expect(answer.status).toBe(404);
    await expect(answer.json()).resolves.toMatchObject({ code: 'unimplemented' });
  });

  it('asks to try again when the service does not answer', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    env.GO_API_URL = 'http://127.0.0.1:1';
    const answer = await call();

    expect(answer.status).toBe(503);
    await expect(answer.json()).resolves.toMatchObject({ code: 'unavailable' });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
