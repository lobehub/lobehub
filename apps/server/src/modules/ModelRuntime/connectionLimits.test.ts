// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withoutConnectionLimits } from './connectionLimits';
import { createUserEndpointGuardedRuntime } from './userEndpointGuard';

/** Longer than the limits below, whose clock in undici is about a second off. */
const SILENCE_MS = 2500;

describe('withoutConnectionLimits', () => {
  const original = getGlobalDispatcher();
  const impatient = new Agent({ bodyTimeout: 200, headersTimeout: 200 });
  let server: Server;
  let baseURL: string;

  beforeAll(async () => {
    setGlobalDispatcher(impatient);
    server = createServer((request, response) => {
      if (request.url === '/body') response.write('begin ');
      setTimeout(() => response.end('end'), SILENCE_MS);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    setGlobalDispatcher(original);
    await impatient.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const createRuntime = () =>
    createUserEndpointGuardedRuntime({
      create: () => ({
        read: async (path: string) => (await fetch(baseURL + path)).text(),
      }),
      endpoints: [],
      provider: 'openai',
    });

  it.concurrent.each([
    ['/headers', 'end'],
    ['/body', 'begin end'],
  ])('waits through a silence before %s', async (path, answer) => {
    const runtime = createRuntime();

    await expect(withoutConnectionLimits(() => runtime.read(path))).resolves.toBe(answer);
  });

  it.concurrent.each(['/headers', '/body'])('keeps the limits elsewhere: %s', async (path) => {
    await expect(createRuntime().read(path)).rejects.toThrow(/fetch failed|terminated/);
  });
});
